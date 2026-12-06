import type React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2 } from 'lucide-react';
import { cn } from './cn';
import { useT } from '@/lib/i18n';

export const buttonStyles = cva(
  'focus-ring relative inline-flex select-none items-center justify-center gap-2 whitespace-nowrap font-semibold transition-colors disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50',
  {
    variants: {
      variant: {
        primary: 'bg-brand text-ink hover:bg-brand-400 active:bg-brand-600',
        secondary: 'border border-line bg-surface-raised text-fg hover:bg-surface-sunken',
        outline: 'border border-line bg-transparent text-fg hover:bg-surface-raised',
        ghost: 'bg-transparent text-muted hover:bg-surface-raised hover:text-fg',
        danger: 'bg-danger-600 text-white hover:bg-danger-800', // #C94A33: white text passes WCAG AA 4.5:1 (#E4634C does not)
        link: 'h-auto min-h-0 px-0 text-info-fg underline-offset-4 hover:underline',
      },
      size: {
        // sm keeps a 44px target on touch screens and becomes dense (36px) on large mouse-driven screens.
        sm: 'h-11 min-w-11 rounded-xl px-3 text-sm lg:h-9 lg:min-w-9 coarse:h-11 coarse:min-w-11',
        md: 'h-11 min-w-11 rounded-2xl px-4 text-sm',
        lg: 'h-14 rounded-2xl px-6 text-base',
      },
      fullWidth: { true: 'w-full', false: '' },
    },
    defaultVariants: { variant: 'primary', size: 'md', fullWidth: false },
  },
);

export type ButtonVariant = NonNullable<VariantProps<typeof buttonStyles>['variant']>;
export type ButtonSize = NonNullable<VariantProps<typeof buttonStyles>['size']>;

export interface ButtonProps extends React.ComponentPropsWithRef<'button'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  /** Shows a spinner, sets aria-busy and disables the button (prevents duplicate submits). */
  loading?: boolean;
  /** Optional text announced/shown while loading, e.g. "Saving…". */
  loadingText?: string;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
}

export function Button({
  variant,
  size,
  fullWidth,
  loading = false,
  loadingText,
  leftIcon,
  rightIcon,
  className,
  children,
  disabled,
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(buttonStyles({ variant, size, fullWidth }), className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? <Loader2 aria-hidden className="size-4 animate-spin" /> : leftIcon}
      {loading && loadingText ? loadingText : children}
      {!loading && rightIcon}
    </button>
  );
}

export interface IconButtonProps extends Omit<React.ComponentPropsWithRef<'button'>, 'children'> {
  /** Accessible name — required because the button has no visible text. */
  label: string;
  icon: React.ReactNode;
  variant?: 'ghost' | 'secondary' | 'primary' | 'danger' | 'outline';
  size?: 'sm' | 'md';
  /** Small dot/count badge, e.g. unread notifications. */
  badge?: number | boolean;
  loading?: boolean;
}

export function IconButton({ label, icon, variant = 'ghost', size = 'md', badge, loading, className, type = 'button', disabled, ...props }: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        buttonStyles({ variant }),
        'relative shrink-0 rounded-full p-0',
        size === 'md' ? 'size-11' : 'size-11 lg:size-9 coarse:size-11',
        className,
      )}
      {...props}
    >
      {loading ? <Loader2 aria-hidden className="size-4 animate-spin" /> : icon}
      {badge ? (
        <span
          aria-hidden
          className={cn(
            'absolute right-1.5 top-1.5 flex min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[10px] font-bold leading-4 text-ink',
            badge === true && 'size-2.5 min-w-0 p-0',
          )}
        >
          {typeof badge === 'number' ? (badge > 99 ? '99+' : badge) : null}
        </span>
      ) : null}
    </button>
  );
}

export function Spinner({ className, label }: { className?: string; label?: string }) {
  const t = useT();
  return (
    <span role="status" className={cn('inline-flex items-center', className)}>
      <Loader2 aria-hidden className="size-5 animate-spin text-muted" />
      <span className="sr-only">{label ?? t('common.loading')}</span>
    </span>
  );
}
