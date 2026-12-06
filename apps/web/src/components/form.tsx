import React, { useId } from 'react';
import { AlertCircle } from 'lucide-react';
import { translate } from '@/lib/i18n/store';
import { cn } from './cn';

/* ------------------------------------------------------------------ */
/* Label / Field                                                       */
/* ------------------------------------------------------------------ */

export interface LabelProps extends React.LabelHTMLAttributes<HTMLLabelElement> {
  required?: boolean;
  optional?: boolean;
}

export function Label({ children, required, optional, className, ...props }: LabelProps) {
  return (
    <label {...props} className={cn('mb-1.5 block text-sm font-medium text-fg', className)}>
      {children}
      {required && (
        <span className="ml-0.5 text-danger-fg" aria-hidden>
          *
        </span>
      )}
      {required && <span className="sr-only"> {translate('shared.form.required')}</span>}
      {optional && !required && <span className="ml-1 text-xs font-normal text-muted">{translate('shared.form.optional')}</span>}
    </label>
  );
}

export interface FieldBaseProps {
  /** Persistent visible label. */
  label?: React.ReactNode;
  /** Helper text shown under the control. */
  hint?: React.ReactNode;
  /** Inline validation message, e.g. `errors.mobile?.message` from react-hook-form. */
  error?: string | null | false;
  /** Shows a "*" marker and sets aria-required. Pair with `<form noValidate>` when validating with zod. */
  required?: boolean;
  /** Shows an "(optional)" marker. */
  optional?: boolean;
  /** Class for the wrapper div. */
  containerClassName?: string;
}

export interface FieldProps extends FieldBaseProps {
  /** id of the control this field labels. Generated if omitted (use the render-prop form to receive it). */
  id?: string;
  className?: string;
  children: React.ReactNode | ((control: FieldControlProps) => React.ReactNode);
}

export interface FieldControlProps {
  id: string;
  'aria-invalid'?: true;
  'aria-describedby'?: string;
  'aria-required'?: true;
}

export function useFieldIds(id?: string) {
  const generated = useId();
  const controlId = id ?? `f${generated.replace(/:/g, '')}`;
  return { controlId, hintId: `${controlId}-hint`, errorId: `${controlId}-error` };
}

/**
 * Field wrapper: label + control + hint + inline error, with aria wiring.
 * For custom controls, use the render-prop form: `<Field label="Plan">{(p) => <MyPicker {...p} />}</Field>`.
 */
export function Field({ id, label, hint, error, required, optional, className, containerClassName, children }: FieldProps) {
  const { controlId, hintId, errorId } = useFieldIds(id);
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined;
  const control: FieldControlProps = {
    id: controlId,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy,
    'aria-required': required ? true : undefined,
  };
  return (
    <div className={cn('min-w-0', containerClassName, className)}>
      {label && (
        <Label htmlFor={controlId} required={required} optional={optional}>
          {label}
        </Label>
      )}
      {typeof children === 'function' ? children(control) : children}
      {hint && !error && (
        <p id={hintId} className="mt-1.5 text-xs text-muted">
          {hint}
        </p>
      )}
      {hint && error && <span id={hintId} className="sr-only">{hint}</span>}
      <FieldError id={errorId} message={error} />
    </div>
  );
}

export function FieldError({ id, message }: { id?: string; message?: string | null | false }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-1.5 flex items-start gap-1 text-xs font-medium text-danger-fg">
      <AlertCircle aria-hidden className="mt-px size-3.5 shrink-0" />
      {message}
    </p>
  );
}

/* ------------------------------------------------------------------ */
/* Controls                                                            */
/* ------------------------------------------------------------------ */

export const controlStyles = cn(
  'block w-full min-w-0 min-h-11 rounded-xl border border-line bg-surface px-3.5 py-2.5 text-fg placeholder:text-subtle shadow-none transition-colors',
  'focus:border-focus focus:outline-none focus:ring-2 focus:ring-focus/30',
  'disabled:cursor-not-allowed disabled:opacity-60',
  'aria-[invalid=true]:border-danger aria-[invalid=true]:focus:ring-danger/30',
  // 16px below lg (and on touch screens) so iOS does not zoom into the field; dense 40px/14px on desktop.
  'text-base lg:min-h-10 lg:text-sm coarse:min-h-11 coarse:text-base',
);

function hasFieldChrome(p: FieldBaseProps) {
  return Boolean(p.label || p.hint || p.error);
}

function splitField<T extends FieldBaseProps>(props: T) {
  const { label, hint, error, required, optional, containerClassName, ...rest } = props;
  return { field: { label, hint, error, required, optional, containerClassName }, rest };
}

export type InputProps = React.ComponentPropsWithRef<'input'> & FieldBaseProps & {
  /** Icon/adornment rendered inside the left edge. */
  leftAdornment?: React.ReactNode;
  rightAdornment?: React.ReactNode;
};

/** Text input. Works bare (`<Input />`) or with field chrome (`<Input label="Mobile" error={…} />`). Spread `register()` onto it. */
export function Input(props: InputProps) {
  const { field, rest } = splitField(props);
  const { leftAdornment, rightAdornment, className, id, ...inputProps } = rest;
  const render = (control?: FieldControlProps) => {
    const input = (
      <input
        id={id}
        {...control}
        required={field.required}
        {...inputProps}
        className={cn(controlStyles, leftAdornment && 'pl-10', rightAdornment && 'pr-10', className)}
      />
    );
    if (!leftAdornment && !rightAdornment) return input;
    return (
      <div className="relative">
        {leftAdornment && <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted">{leftAdornment}</span>}
        {input}
        {rightAdornment && <span className="absolute inset-y-0 right-3 flex items-center text-muted">{rightAdornment}</span>}
      </div>
    );
  };
  if (!hasFieldChrome(field)) return render();
  return <Field id={id} {...field}>{(control) => render(control)}</Field>;
}

export type DateInputProps = Omit<InputProps, 'type'> & { type?: 'date' | 'datetime-local' | 'month' | 'time' };

/** Native date picker (YYYY-MM-DD value). Dates are business dates in Asia/Kolkata — convert with lib/dates. */
export function DateInput({ type = 'date', ...props }: DateInputProps) {
  return <Input type={type} {...props} className={cn('tabular', props.className)} />;
}

export type TextareaProps = React.ComponentPropsWithRef<'textarea'> & FieldBaseProps;

export function Textarea(props: TextareaProps) {
  const { field, rest } = splitField(props);
  const { className, id, rows = 3, ...textareaProps } = rest;
  const render = (control?: FieldControlProps) => (
    <textarea id={id} rows={rows} {...control} required={field.required} {...textareaProps} className={cn(controlStyles, 'resize-y', className)} />
  );
  if (!hasFieldChrome(field)) return render();
  return <Field id={id} {...field}>{(control) => render(control)}</Field>;
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export type SelectProps = React.ComponentPropsWithRef<'select'> & FieldBaseProps & {
  /** Convenience: render these options (children are still rendered after them). */
  options?: SelectOption[];
  /** Adds a first empty option with this text. */
  placeholder?: string;
};

/** Native select (best on mobile and for screen readers). */
export function Select(props: SelectProps) {
  const { field, rest } = splitField(props);
  const { className, id, options, placeholder, children, ...selectProps } = rest;
  const render = (control?: FieldControlProps) => (
    <select id={id} {...control} required={field.required} {...selectProps} className={cn(controlStyles, 'pr-9', className)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options?.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
      {children}
    </select>
  );
  if (!hasFieldChrome(field)) return render();
  return <Field id={id} {...field}>{(control) => render(control)}</Field>;
}

export type CheckboxProps = Omit<React.ComponentPropsWithRef<'input'>, 'type'> & {
  label: React.ReactNode;
  description?: React.ReactNode;
  error?: string | null | false;
};

/** Native checkbox with a 44px tap row. Works with `register()` (boolean value). */
export function Checkbox({ label, description, error, className, id, required, ...props }: CheckboxProps) {
  const { controlId, hintId, errorId } = useFieldIds(id);
  const describedBy = [description ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className={className}>
      <label htmlFor={controlId} className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
        <input
          id={controlId}
          type="checkbox"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          required={required}
          {...props}
          className="mt-0.5 size-5 shrink-0 cursor-pointer rounded-md border-line bg-surface text-brand-600 focus:ring-2 focus:ring-focus/40 focus:ring-offset-0 disabled:cursor-not-allowed disabled:opacity-60"
        />
        <span className="min-w-0 text-sm">
          <span className="font-medium text-fg">
            {label}
            {required && <span className="ml-0.5 text-danger-fg" aria-hidden>*</span>}
          </span>
          {description && (
            <span id={hintId} className="mt-0.5 block text-xs text-muted">
              {description}
            </span>
          )}
        </span>
      </label>
      <FieldError id={errorId} message={error} />
    </div>
  );
}

export type SwitchProps = Omit<React.ComponentPropsWithRef<'input'>, 'type'> & {
  label: React.ReactNode;
  description?: React.ReactNode;
};

/** On/off switch (native checkbox with role="switch"); works with `register()`. */
export function Switch({ label, description, className, id, ...props }: SwitchProps) {
  const { controlId, hintId } = useFieldIds(id);
  return (
    <label htmlFor={controlId} className={cn('flex min-h-11 cursor-pointer items-center justify-between gap-4 py-2', className)}>
      <span className="min-w-0 text-sm">
        <span className="font-medium text-fg">{label}</span>
        {description && (
          <span id={hintId} className="mt-0.5 block text-xs text-muted">
            {description}
          </span>
        )}
      </span>
      <span className="relative inline-flex shrink-0">
        <input
          id={controlId}
          type="checkbox"
          role="switch"
          aria-describedby={description ? hintId : undefined}
          {...props}
          className="peer sr-only"
        />
        <span
          aria-hidden
          className="h-7 w-12 rounded-full bg-line transition-colors peer-checked:bg-mint-600 peer-focus-visible:ring-2 peer-focus-visible:ring-focus peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-canvas peer-disabled:opacity-50"
        />
        <span
          aria-hidden
          className="pointer-events-none absolute left-1 top-1 size-5 rounded-full bg-white shadow transition-transform peer-checked:translate-x-5"
        />
      </span>
    </label>
  );
}

/* ------------------------------------------------------------------ */
/* Layout helpers                                                      */
/* ------------------------------------------------------------------ */

const formGridCols = { 1: '', 2: 'sm:grid-cols-2', 3: 'sm:grid-cols-2 lg:grid-cols-3', 4: 'sm:grid-cols-2 lg:grid-cols-4' } as const;

/**
 * Responsive field grid: 1 column on phones, 2 from sm, 3 (or 4) from lg. Children get min-w-0 so long values and
 * native date inputs never overflow. Span a field across the row with `className="sm:col-span-full"` (see `fullRow`).
 */
export function FormGrid({ columns = 2, className, children, ...props }: React.HTMLAttributes<HTMLDivElement> & { columns?: 1 | 2 | 3 | 4 }) {
  return (
    <div {...props} className={cn('grid grid-cols-1 gap-4 [&>*]:min-w-0', formGridCols[columns], className)}>
      {children}
    </div>
  );
}

/** Class for a FormGrid child that should take the whole row (textarea, consent, address). */
export const fullRow = 'sm:col-span-full';

/** Form button row: full-width stacked buttons on phones (primary first), right-aligned row from sm. Put the primary button last. */
export function FormActions({ className, children, align = 'end' }: { className?: string; children: React.ReactNode; align?: 'start' | 'end' | 'between' }) {
  return (
    <div
      className={cn(
        'flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:flex-wrap sm:items-center [&>*]:w-full sm:[&>*]:w-auto',
        align === 'end' ? 'sm:justify-end' : align === 'between' ? 'sm:justify-between' : 'sm:justify-start',
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Group of related controls with a legend (radio groups, consent blocks). */
export function Fieldset({ legend, description, children, className }: { legend: React.ReactNode; description?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <fieldset className={cn('min-w-0 space-y-3', className)}>
      <legend className="font-display text-base font-semibold text-fg">{legend}</legend>
      {description && <p className="-mt-1 text-sm text-muted">{description}</p>}
      {children}
    </fieldset>
  );
}

export type RadioGroupProps = {
  name: string;
  label: React.ReactNode;
  options: Array<SelectOption & { description?: React.ReactNode }>;
  value?: string;
  onChange?: (value: string) => void;
  error?: string | null | false;
  required?: boolean;
  className?: string;
  /** Pass `register('field')` result here instead of value/onChange to use uncontrolled RHF mode. */
  inputProps?: Omit<React.ComponentPropsWithRef<'input'>, 'type' | 'value'>;
};

/** Radio cards (thumb-friendly). Controlled via value/onChange, or uncontrolled via inputProps={register('x')}. */
export function RadioGroup({ name, label, options, value, onChange, error, required, className, inputProps }: RadioGroupProps) {
  const errorId = `${name}-error`;
  return (
    <fieldset className={cn('min-w-0', className)} aria-describedby={error ? errorId : undefined}>
      <legend className="mb-1.5 text-sm font-medium text-fg">
        {label}
        {required && <span className="ml-0.5 text-danger-fg" aria-hidden>*</span>}
      </legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((o) => (
          <label
            key={o.value}
            className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-line bg-surface px-3.5 py-2.5 has-[:checked]:border-brand has-[:checked]:bg-brand/10 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus"
          >
            <input
              type="radio"
              name={name}
              value={o.value}
              disabled={o.disabled}
              {...(inputProps ?? { checked: value === o.value, onChange: () => onChange?.(o.value) })}
              className="mt-0.5 size-4 border-line bg-surface text-brand-600 focus:ring-0 focus:ring-offset-0"
            />
            <span className="min-w-0 break-words text-sm">
              <span className="font-medium text-fg">{o.label}</span>
              {o.description && <span className="mt-0.5 block text-xs text-muted">{o.description}</span>}
            </span>
          </label>
        ))}
      </div>
      <FieldError id={errorId} message={error} />
    </fieldset>
  );
}
