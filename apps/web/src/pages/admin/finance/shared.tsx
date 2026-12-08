/**
 * Shared helpers for the admin finance & operations pages (Memberships, Payments, Invoices, Staff, Attendance).
 * Pages only talk to the backend through `api` from '@/lib/api/client'.
 */
import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { PdfResult } from '@/lib/api/types';
import { userMessageForError } from '@/lib/api/errors';
import { formatINR } from '@/lib/money';
import { useAuth } from '@/app/auth-context';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { cn, controlStyles, FieldError, Label, Spinner, StatusChip, notify } from '@/components/ui';
import { translate, useT } from '@/lib/i18n';
import type { MemberListItem, PaymentMode, PlanType, RolePermissions } from '@/types/domain';

// ---------------------------------------------------------------------------
// Labels: lookup tables whose getters read the current language each time they are used.
// ---------------------------------------------------------------------------

const PAYMENT_MODES: PaymentMode[] = ['cash', 'upi', 'card', 'bank_transfer', 'other'];

export const PAYMENT_MODE_LABEL: Record<PaymentMode, string> = {
  get cash() { return translate('adminFinance.paymentMode.cash'); },
  get upi() { return translate('adminFinance.paymentMode.upi'); },
  get card() { return translate('adminFinance.paymentMode.card'); },
  get bank_transfer() { return translate('adminFinance.paymentMode.bank_transfer'); },
  get other() { return translate('adminFinance.paymentMode.otherMode'); },
};

export const PAYMENT_MODE_OPTIONS: Array<{ value: PaymentMode; readonly label: string }> = PAYMENT_MODES.map((value) => ({
  value,
  get label() { return PAYMENT_MODE_LABEL[value]; },
}));

export const PLAN_TYPE_LABEL: Record<PlanType, string> = {
  get monthly() { return translate('adminFinance.planType.monthly'); },
  get quarterly() { return translate('adminFinance.planType.quarterly'); },
  get half_yearly() { return translate('adminFinance.planType.half_yearly'); },
  get yearly() { return translate('adminFinance.planType.yearly'); },
  get custom() { return translate('adminFinance.planType.custom'); },
};

export const PLAN_TYPE_MONTHS: Record<Exclude<PlanType, 'custom'>, number> = {
  monthly: 1,
  quarterly: 3,
  half_yearly: 6,
  yearly: 12,
};

export function errorText(error: unknown): string {
  return userMessageForError(error);
}

/** Basis points → "18%" / "12.5%". */
export function formatBps(bps: number): string {
  const pct = bps / 100;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(2).replace(/0+$/, '')}%`;
}

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

/** Current user's effective permission flags (admin defaults to full access unless explicitly restricted). */
export function usePermissions(): RolePermissions & { isAdmin: boolean } {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const p = user?.permissions;
  return {
    isAdmin,
    health_access: Boolean(p?.health_access),
    export_reports: isAdmin ? p?.export_reports !== false : Boolean(p?.export_reports),
    manage_payments: isAdmin ? p?.manage_payments !== false : Boolean(p?.manage_payments),
    reverse_payments: isAdmin ? p?.reverse_payments !== false : Boolean(p?.reverse_payments),
    manage_staff: isAdmin ? p?.manage_staff !== false : Boolean(p?.manage_staff),
    manage_settings: isAdmin ? p?.manage_settings !== false : Boolean(p?.manage_settings),
    manage_roles: isAdmin ? p?.manage_roles !== false : Boolean(p?.manage_roles),
    manage_coupons: isAdmin ? p?.manage_coupons !== false : Boolean(p?.manage_coupons),
    send_whatsapp: isAdmin ? p?.send_whatsapp !== false : Boolean(p?.send_whatsapp),
    import_data: isAdmin ? p?.import_data !== false : Boolean(p?.import_data),
    // Server: upi_can_verify() = is_admin() and has_app_permission('verify_upi_payments'); staff never verify.
    verify_upi_payments: isAdmin && p?.verify_upi_payments !== false,
  };
}

// ---------------------------------------------------------------------------
// URL-synced filters (dashboard tiles deep-link with ?status=… etc.)
// ---------------------------------------------------------------------------

/**
 * Keeps a flat set of string filters in the query string. Empty / default values are removed from the URL.
 * Changing any filter other than `page` resets `page` to 1.
 */
export function useUrlFilters<K extends string>(defaults: Record<K, string>) {
  const [params, setParams] = useSearchParams();
  const defaultsRef = useRef(defaults);
  const values = useMemo(() => {
    const out = {} as Record<K, string>;
    for (const key of Object.keys(defaultsRef.current) as K[]) out[key] = params.get(key) ?? defaultsRef.current[key];
    return out;
  }, [params]);

  const set = useCallback(
    (patch: Partial<Record<K, string>>) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          const touchesNonPage = Object.keys(patch).some((k) => k !== 'page');
          for (const [key, value] of Object.entries(patch) as Array<[K, string | undefined]>) {
            if (value === undefined || value === '' || value === defaultsRef.current[key]) next.delete(key);
            else next.set(key, value);
          }
          if (touchesNonPage && !('page' in patch)) next.delete('page');
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const reset = useCallback(() => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const key of Object.keys(defaultsRef.current)) next.delete(key);
      return next;
    }, { replace: true });
  }, [setParams]);

  const activeCount = (Object.keys(defaultsRef.current) as K[]).filter(
    (k) => k !== 'page' && values[k] !== defaultsRef.current[k],
  ).length;

  return { values, set, reset, activeCount };
}

/** Search box state that is debounced into a URL filter. */
export function useDebouncedUrlSearch(value: string, onCommit: (v: string) => void) {
  const [text, setText] = useState(value);
  const debounced = useDebouncedValue(text, 300);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  useEffect(() => {
    if (debounced !== value) commitRef.current(debounced);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);
  useEffect(() => {
    // External change (e.g. "Clear filters"): reflect it in the box.
    setText((current) => (current === debounced && value !== current ? value : current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return [text, setText] as const;
}

// ---------------------------------------------------------------------------
// PDF delivery: preview / download / share
// ---------------------------------------------------------------------------

export type PdfAction = 'download' | 'share' | 'preview';

function triggerDownload(result: PdfResult) {
  const url = URL.createObjectURL(result.blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = result.filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Share uses the Web Share API with a file when the device supports it (Android/iOS, some desktops);
 * otherwise falls back to a download. Returns what actually happened.
 */
export async function deliverPdf(result: PdfResult, action: PdfAction, title?: string): Promise<'downloaded' | 'shared' | 'previewed' | 'cancelled'> {
  if (action === 'share') {
    const file = new File([result.blob], result.filename, { type: 'application/pdf' });
    const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
    if (typeof nav.share === 'function' && nav.canShare?.({ files: [file] })) {
      try {
        await nav.share({ files: [file], title: title ?? result.filename });
        return 'shared';
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
        // Fall through to download if sharing failed for another reason.
      }
    }
    triggerDownload(result);
    return 'downloaded';
  }
  if (action === 'preview') {
    const url = URL.createObjectURL(result.blob);
    const win = window.open(url, '_blank', 'noopener');
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    if (!win) {
      // Pop-up blocked: download instead so the user still gets the document.
      triggerDownload(result);
      return 'downloaded';
    }
    return 'previewed';
  }
  triggerDownload(result);
  return 'downloaded';
}

/** Hook wrapper with a pending key (prevents double taps) and toasts. */
export function usePdfDelivery() {
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const run = useCallback(async (key: string, load: () => Promise<PdfResult>, action: PdfAction, title?: string) => {
    if (pendingKey) return;
    setPendingKey(key);
    try {
      const result = await load();
      const outcome = await deliverPdf(result, action, title);
      if (outcome === 'shared') notify.success(translate('adminFinance.pdf.shared'));
      else if (outcome === 'downloaded') notify.success(translate(action === 'share' ? 'adminFinance.pdf.downloadedNoShare' : 'adminFinance.pdf.downloaded'));
    } catch (error) {
      notify.error(translate('adminFinance.pdf.failed'), errorText(error));
    } finally {
      setPendingKey(null);
    }
  }, [pendingKey]);
  return { run, pendingKey };
}

// ---------------------------------------------------------------------------
// CSV helper (client-side exports of already-loaded data)
// ---------------------------------------------------------------------------

export function toCsv(headers: string[], rows: Array<Array<string | number | null | undefined>>): string {
  const esc = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    // Neutralise spreadsheet formula injection.
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\r\n');
}

export function downloadText(filename: string, content: string, type = 'text/csv;charset=utf-8') {
  triggerDownload({ blob: new Blob(['﻿', content], { type }), filename });
}

// ---------------------------------------------------------------------------
// Member search picker (combobox) — admin finance dialogs
// ---------------------------------------------------------------------------

export interface MemberPickerProps {
  label?: string;
  value: MemberListItem | null;
  onChange: (member: MemberListItem | null) => void;
  error?: string;
  required?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
}

export function MemberPicker({ label: labelProp, value, onChange, error, required, disabled, autoFocus }: MemberPickerProps) {
  const t = useT();
  const label = labelProp ?? t('adminFinance.labels.member');
  const id = useId();
  const listId = `${id}-list`;
  const errorId = `${id}-error`;
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const debounced = useDebouncedValue(text.trim(), 250);
  const query = useQuery({
    queryKey: ['member-picker', debounced],
    queryFn: () => api.members.list({ search: debounced, page_size: 8, sort: 'name' }),
    enabled: open && debounced.length >= 2,
    staleTime: 30_000,
  });
  const rows = query.data?.rows ?? [];

  if (value) {
    return (
      <div>
        <Label htmlFor={id} required={required}>{label}</Label>
        <div className="mt-1.5 flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface-sunken px-3 py-2">
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-fg">{value.full_name}</div>
            <div className="truncate text-xs text-muted tabular">{value.member_code} · {value.phone}</div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <StatusChip status={value.status} kind="member" />
            {!disabled && (
              <button
                id={id}
                type="button"
                className="focus-ring inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-medium text-info-fg hover:underline lg:min-h-8"
                onClick={() => { onChange(null); setText(''); setOpen(true); }}
              >
                <X aria-hidden className="size-4" /> {t('adminFinance.memberPicker.change')}
              </button>
            )}
          </div>
        </div>
        <FieldError id={errorId} message={error} />
      </div>
    );
  }

  const choose = (m: MemberListItem) => { onChange(m); setOpen(false); setText(''); };

  return (
    <div className="relative">
      <Label htmlFor={id} required={required}>{label}</Label>
      <div className="relative mt-1.5">
        <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
        <input
          id={id}
          role="combobox"
          aria-expanded={open && debounced.length >= 2}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          aria-activedescendant={open && rows[active] ? `${listId}-${rows[active].id}` : undefined}
          autoComplete="off"
          autoFocus={autoFocus}
          disabled={disabled}
          placeholder={t('adminFinance.memberPicker.placeholder')}
          className={cn(controlStyles, 'pl-9')}
          value={text}
          onChange={(e) => { setText(e.target.value); setOpen(true); setActive(0); }}
          onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(rows.length - 1, a + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
            else if (e.key === 'Enter' && open && rows[active]) { e.preventDefault(); choose(rows[active]); }
            else if (e.key === 'Escape') setOpen(false);
          }}
        />
      </div>
      {open && debounced.length >= 2 && (
        <ul
          id={listId}
          role="listbox"
          aria-label={t('adminFinance.memberPicker.listLabel')}
          className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-xl border border-line bg-surface py-1 shadow-card"
        >
          {query.isFetching && rows.length === 0 && (
            <li className="flex items-center gap-2 px-3 py-2 text-sm text-muted"><Spinner label={t('adminFinance.memberPicker.searching')} /> {t('adminFinance.memberPicker.searchingDots')}</li>
          )}
          {query.isError && <li className="px-3 py-2 text-sm text-danger-fg">{errorText(query.error)}</li>}
          {!query.isFetching && !query.isError && rows.length === 0 && (
            <li className="px-3 py-2 text-sm text-muted">{t('adminFinance.memberPicker.noMatch', { query: debounced })}</li>
          )}
          {rows.map((m, i) => (
            <li
              key={m.id}
              id={`${listId}-${m.id}`}
              role="option"
              aria-selected={i === active}
              className={cn('flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm', i === active ? 'bg-surface-raised' : 'hover:bg-surface-raised')}
              onMouseDown={(e) => { e.preventDefault(); choose(m); }}
              onMouseEnter={() => setActive(i)}
            >
              <span className="min-w-0">
                <span className="block truncate font-medium text-fg">{m.full_name}</span>
                <span className="block truncate text-xs text-muted tabular">{m.member_code} · {m.phone}</span>
              </span>
              <StatusChip status={m.status} kind="member" />
            </li>
          ))}
        </ul>
      )}
      {!open && debounced.length < 2 && !error && <p className="mt-1 text-xs text-muted">{t('adminFinance.memberPicker.minChars')}</p>}
      <FieldError id={errorId} message={error} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small presentational bits
// ---------------------------------------------------------------------------

export function Money({ minor, className, muted }: { minor: number; className?: string; muted?: boolean }) {
  return <span className={cn('tabular', muted && 'text-muted', className)}>{formatINR(minor)}</span>;
}

/**
 * KPI tiles in the member app's stat-card look (dark rounded card, small coloured icon + label, big number).
 * Tone colours the number; the icon is decorative (the label says what it is).
 */
export function TotalsStrip({ items }: { items: Array<{ label: string; value: React.ReactNode; tone?: 'default' | 'positive' | 'warn' | 'danger'; icon?: React.ReactNode }> }) {
  const toneClass = { default: 'text-fg', positive: 'text-positive-fg', warn: 'text-warn-fg', danger: 'text-danger-fg' };
  const iconClass = { default: 'bg-surface-raised text-brand', positive: 'bg-mint/15 text-positive-fg', warn: 'bg-brand/15 text-warn-fg', danger: 'bg-danger/15 text-danger-fg' };
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {items.map((item) => (
        <div key={item.label} className="flex min-w-0 flex-col gap-3 rounded-card border border-white/[0.07] bg-surface p-4">
          <dt className="flex min-w-0 items-center gap-2 text-sm font-medium text-muted">
            {item.icon && (
              <span aria-hidden className={cn('flex size-8 shrink-0 items-center justify-center rounded-full [&>svg]:size-4', iconClass[item.tone ?? 'default'])}>{item.icon}</span>
            )}
            <span className="min-w-0 break-words">{item.label}</span>
          </dt>
          <dd className={cn('break-words font-display text-[1.6rem] font-semibold leading-none tabular', toneClass[item.tone ?? 'default'])}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
