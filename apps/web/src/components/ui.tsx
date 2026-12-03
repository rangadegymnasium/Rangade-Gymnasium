import React from 'react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: Array<string | undefined | null | false>) {
  return twMerge(clsx(inputs));
}

export function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('rounded-2xl border border-adminline bg-white p-4 shadow-card', className)}>{children}</div>;
}

export function DarkCard({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('rounded-2xl border border-surface-line bg-surface p-4', className)}>{children}</div>;
}

export function Button({ children, className, variant = 'primary', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' | 'ghost' }) {
  const styles = {
    primary: 'bg-brand text-ink hover:bg-brand-600',
    secondary: 'bg-canvas text-adminink hover:bg-adminline',
    danger: 'bg-danger text-white hover:opacity-90',
    ghost: 'text-adminmuted hover:bg-canvas',
  }[variant];
  return <button className={cn('inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition disabled:opacity-50', styles, className)} {...props}>{children}</button>;
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cn('w-full rounded-xl border border-adminline bg-white px-3 py-2 text-sm text-adminink outline-none focus:border-brand', props.className)} />;
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={cn('w-full rounded-xl border border-adminline bg-white px-3 py-2 text-sm text-adminink outline-none focus:border-brand', props.className)} />;
}

export function Label({ children, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return <label {...props} className="mb-1 block text-xs font-medium text-adminmuted">{children}</label>;
}

export function PageTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mb-4">
      <h1 className="font-display text-2xl font-bold text-adminink">{title}</h1>
      {subtitle && <p className="text-sm text-adminmuted">{subtitle}</p>}
    </div>
  );
}

export function Empty({ message }: { message: string }) {
  return <div className="rounded-2xl border border-dashed border-adminline p-8 text-center text-sm text-adminmuted">{message}</div>;
}

export function StatCard({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <Card>
      <div className="text-xs text-adminmuted">{label}</div>
      <div className="mt-1 font-display text-2xl font-bold tabular">{value}</div>
      {hint && <div className="mt-1 text-xs text-adminmuted">{hint}</div>}
    </Card>
  );
}
