import type React from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { cn } from './cn';
import { translate, useLanguage, useT } from '@/lib/i18n';

export interface Breadcrumb {
  label: string;
  to?: string;
}

export interface PageHeaderProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Right-side actions; keep ONE primary action per view (DSD 4.3). */
  actions?: React.ReactNode;
  /** Back link for detail pages (mobile + admin). */
  backTo?: string;
  backLabel?: string;
  breadcrumbs?: Breadcrumb[];
  /** Extra content under the title (status chips, meta). */
  meta?: React.ReactNode;
  className?: string;
}

/** Page title block. Renders the page's single <h1>. */
export function PageHeader({ title, description, actions, backTo, backLabel, breadcrumbs, meta, className }: PageHeaderProps) {
  const t = useT();
  return (
    <header className={cn('mb-5 lg:mb-6', className)}>
      {backTo && (
        <Link to={backTo} className="focus-ring -ml-2 mb-2 inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-medium text-muted hover:text-fg lg:min-h-8 coarse:min-h-11">
          <ChevronLeft aria-hidden className="size-4" /> {backLabel ?? t('common.back')}
        </Link>
      )}
      {breadcrumbs && breadcrumbs.length > 0 && (
        <nav aria-label="Breadcrumb" className="mb-1 min-w-0 text-xs text-muted">
          {/* One line; long crumbs (member names) truncate instead of wrapping or overflowing. Full text stays in title. */}
          <ol className="flex min-w-0 items-center gap-1">
            {breadcrumbs.map((b, i) => (
              <li key={`${b.label}-${i}`} className="flex min-w-0 items-center gap-1">
                {i > 0 && <span aria-hidden className="shrink-0">/</span>}
                {b.to ? (
                  <Link to={b.to} title={b.label} className="focus-ring block truncate rounded hover:text-fg hover:underline">{b.label}</Link>
                ) : (
                  <span aria-current="page" title={b.label} className="block truncate">{b.label}</span>
                )}
              </li>
            ))}
          </ol>
        </nav>
      )}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="break-words font-display text-2xl font-bold leading-tight tracking-tight text-fg sm:text-[1.75rem]">{title}</h1>
          {description && <p className="mt-1 text-sm text-muted">{description}</p>}
          {meta && <div className="mt-2 flex flex-wrap items-center gap-2">{meta}</div>}
        </div>
        {/* Phones: actions grow to fill the row (a single primary action is full width) and wrap; from sm they sit beside the title. */}
        {actions && <div data-page-actions="" className="flex flex-wrap items-center gap-2 [&>*]:flex-1 sm:justify-end sm:[&>*]:flex-none">{actions}</div>}
      </div>
    </header>
  );
}

/** @deprecated use PageHeader. Kept for existing pages. */
export function PageTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return <PageHeader title={title} description={subtitle} className="mb-4" />;
}

/** Mobile greeting header (Turbin style): "Good morning," + big first name, with optional right slot (avatar/bell). */
export function GreetingHeader({ name, subtitle, right, className }: { name: string; subtitle?: React.ReactNode; right?: React.ReactNode; className?: string }) {
  useLanguage();
  return (
    <div className={cn('mb-5 flex items-start justify-between gap-3', className)}>
      <div className="min-w-0">
        <p className="text-sm text-muted">{greeting()},</p>
        <h1 className="truncate font-display text-[1.75rem] font-bold leading-tight tracking-tight text-fg">{name}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {right}
    </div>
  );
}

/** Greeting by hour in Asia/Kolkata. */
export function greeting(now: Date = new Date()): string {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }).format(now));
  if (hour < 12) return translate('common.greeting.morning');
  if (hour < 17) return translate('common.greeting.afternoon');
  return translate('common.greeting.evening');
}
