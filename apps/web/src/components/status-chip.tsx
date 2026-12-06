import type React from 'react';
import {
  AlertTriangle,
  Ban,
  CalendarClock,
  CalendarOff,
  CheckCircle2,
  CircleDashed,
  CircleDot,
  Clock,
  FileCheck2,
  FileX2,
  Hourglass,
  Loader,
  MailCheck,
  PauseCircle,
  RotateCcw,
  Send,
  ShieldAlert,
  Snowflake,
  Sparkles,
  TimerOff,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { cn } from './cn';
import { getLanguage, hasKey, translateIn, useLanguage } from '@/lib/i18n';

export type ChipTone = 'positive' | 'info' | 'warn' | 'danger' | 'neutral' | 'accent';

export type StatusKind = 'member' | 'membership' | 'payment' | 'invoice' | 'attendance' | 'reminder' | 'task' | 'account' | 'request' | 'generic';

interface StatusDef {
  label: string;
  tone: ChipTone;
  icon: LucideIcon;
}

const S = (label: string, tone: ChipTone, icon: LucideIcon): StatusDef => ({ label, tone, icon });

/** Shared defaults by status key; per-kind overrides below. Unknown keys are humanised with a neutral tone. */
const common: Record<string, StatusDef> = {
  // member / membership
  enquiry: S('Enquiry', 'info', Sparkles),
  active: S('Active', 'positive', CheckCircle2),
  upcoming: S('Upcoming', 'info', CalendarClock),
  scheduled: S('Scheduled', 'info', CalendarClock),
  expiring_soon: S('Expiring soon', 'warn', Hourglass),
  expired: S('Expired', 'danger', TimerOff),
  on_hold: S('On hold', 'neutral', PauseCircle),
  frozen: S('Frozen', 'info', Snowflake),
  cancelled: S('Cancelled', 'neutral', Ban),
  // payment
  pending: S('Pending', 'warn', Clock),
  partially_paid: S('Part paid', 'warn', CircleDot),
  part_paid: S('Part paid', 'warn', CircleDot),
  paid: S('Paid', 'positive', CheckCircle2),
  failed: S('Failed', 'danger', XCircle),
  disputed: S('Disputed', 'danger', ShieldAlert),
  reversed: S('Reversed', 'neutral', RotateCcw),
  adjusted: S('Adjusted', 'neutral', RotateCcw),
  refunded: S('Refunded', 'neutral', RotateCcw),
  overdue: S('Overdue', 'danger', AlertTriangle),
  due: S('Due', 'warn', Clock),
  // invoice
  draft: S('Draft', 'neutral', CircleDashed),
  finalised: S('Issued', 'positive', FileCheck2),
  issued: S('Issued', 'positive', FileCheck2),
  credit_note: S('Credit note', 'info', FileX2),
  void: S('Void', 'neutral', FileX2),
  // attendance
  present: S('Present', 'positive', CheckCircle2),
  late: S('Late', 'warn', Clock),
  half_day: S('Half day', 'info', CircleDot),
  absent: S('Absent', 'danger', XCircle),
  leave: S('Leave', 'neutral', CalendarOff),
  weekly_off: S('Weekly off', 'neutral', CalendarOff),
  checked_in: S('Checked in', 'positive', CircleDot),
  checked_out: S('Checked out', 'neutral', CheckCircle2),
  not_checked_in: S('Not checked in', 'warn', Clock),
  // reminders / notifications
  processing: S('Sending', 'info', Loader),
  queued: S('Queued', 'info', Clock),
  sent: S('Sent', 'info', Send),
  delivered: S('Delivered', 'positive', MailCheck),
  suppressed: S('Suppressed', 'neutral', Ban),
  paused: S('Paused', 'neutral', PauseCircle),
  skipped: S('Skipped', 'neutral', Ban),
  ready_manual: S('In WhatsApp queue', 'info', Clock),
  // tasks
  open: S('Open', 'info', CircleDashed),
  in_progress: S('In progress', 'accent', Loader),
  completed: S('Completed', 'positive', CheckCircle2),
  done: S('Done', 'positive', CheckCircle2),
  escalated: S('Escalated', 'danger', AlertTriangle),
  rescheduled: S('Rescheduled', 'info', CalendarClock),
  // accounts
  invited: S('Invited', 'info', Send),
  suspended: S('Suspended', 'danger', PauseCircle),
  deactivated: S('Deactivated', 'neutral', Ban),
  // privacy / data requests
  received: S('Received', 'info', Clock),
  in_review: S('In review', 'accent', Loader),
  approved: S('Approved', 'positive', CheckCircle2),
  rejected: S('Rejected', 'danger', XCircle),
  // generic
  success: S('Success', 'positive', CheckCircle2),
  error: S('Error', 'danger', XCircle),
  warning: S('Warning', 'warn', AlertTriangle),
  info: S('Info', 'info', CircleDot),
  low: S('Low', 'neutral', CircleDot),
  normal: S('Normal', 'info', CircleDot),
  high: S('High', 'danger', AlertTriangle),
};

const overrides: Partial<Record<StatusKind, Record<string, Partial<StatusDef>>>> = {
  invoice: { adjusted: { tone: 'info' }, cancelled: { tone: 'danger', icon: FileX2 } },
  attendance: { leave: { label: 'On leave' } },
};

/** Label in the current language: `status.<key>` (English fallback), else the given English label. */
function localisedLabel(key: string, english: string): string {
  const messageKey = `status.${key}`;
  return hasKey(messageKey) ? translateIn(getLanguage(), messageKey) : english;
}

export function humaniseStatus(status: string): string {
  const s = status.replace(/[_-]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function resolveStatus(status: string | null | undefined, kind: StatusKind = 'generic'): StatusDef {
  const key = (status ?? 'unknown').toLowerCase();
  const base = common[key] ?? S(humaniseStatus(key), 'neutral', CircleDot);
  const resolved = { ...base, ...(overrides[kind]?.[key] ?? {}) };
  const labelKey = kind === 'attendance' && key === 'leave' ? 'on_leave' : key;
  return { ...resolved, label: localisedLabel(labelKey, resolved.label) };
}

const toneClass: Record<ChipTone, string> = {
  positive: 'bg-mint/20 text-positive-fg ring-mint/40',
  info: 'bg-teal/15 text-info-fg ring-teal/30',
  warn: 'bg-brand/20 text-warn-fg ring-brand/40',
  danger: 'bg-danger/15 text-danger-fg ring-danger/30',
  neutral: 'bg-line/60 text-muted ring-line',
  accent: 'bg-brand text-ink ring-brand',
};

export interface StatusChipProps {
  /** Raw status value from the API, e.g. "expiring_soon", "partially_paid", "weekly_off". */
  status: string | null | undefined;
  /** Domain, to pick the right wording where the same key differs between domains. */
  kind?: StatusKind;
  /** Override the displayed label. */
  label?: string;
  /** Override the tone. */
  tone?: ChipTone;
  icon?: React.ReactNode | false;
  size?: 'sm' | 'md';
  className?: string;
}

/** Status pill: text + colour + icon so status is never colour-only (DSD 4.3). */
export function StatusChip({ status, kind = 'generic', label, tone, icon, size = 'sm', className }: StatusChipProps) {
  useLanguage();
  const def = resolveStatus(status, kind);
  const Icon = def.icon;
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1 whitespace-nowrap rounded-full font-semibold ring-1 ring-inset',
        size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-3 py-1 text-sm',
        toneClass[tone ?? def.tone],
        className,
      )}
    >
      {icon === false ? null : (icon ?? <Icon aria-hidden className={size === 'sm' ? 'size-3.5' : 'size-4'} />)}
      <span className="truncate">{label ?? def.label}</span>
    </span>
  );
}

/** Generic pill for non-status tags (plan names, channels, roles). */
export function Chip({ children, tone = 'neutral', className }: { children: React.ReactNode; tone?: ChipTone; className?: string }) {
  return <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', toneClass[tone], className)}>{children}</span>;
}
