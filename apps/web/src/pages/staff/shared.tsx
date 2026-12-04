/**
 * Shared pieces for the staff mobile workspace (DSD 6, PRD 5.4, SOP 9.2, TSD 7.4 / 13.3).
 * Owned by the staff page agent. Everything here goes through `api` — never Supabase directly.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CloudOff, HelpCircle, LogIn, LogOut, RefreshCw, Timer, WifiOff, XCircle } from 'lucide-react';
import { api } from '@/lib/api/client';
import { isApiError, userMessageForError } from '@/lib/api/errors';
import { addDaysToDate, formatTime, gymToday, startOfMonthString } from '@/lib/dates';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { useHaptics } from '@/hooks/useHaptics';
import { Button, Card, Skeleton, StatusChip, cn, notify } from '@/components/ui';
import type { AttendanceRecord, AttendanceToday, StaffProfile, TaskStatus, TaskType } from '@/types/domain';

/* ------------------------------------------------------------------ */
/* Query keys                                                          */
/* ------------------------------------------------------------------ */

export const staffKeys = {
  today: ['staff', 'attendance', 'today'] as const,
  history: (from: string, to: string) => ['staff', 'attendance', 'history', from, to] as const,
  historyAll: ['staff', 'attendance', 'history'] as const,
  tasks: ['staff', 'tasks'] as const,
  memberSearch: (q: string) => ['staff', 'members', 'search', q] as const,
  member: (id: string) => ['staff', 'members', 'summary', id] as const,
};

/* ------------------------------------------------------------------ */
/* Copy (kept as whole sentences for later Marathi/Hindi extraction)   */
/* ------------------------------------------------------------------ */

export const TASK_TYPE_LABEL: Record<TaskType, string> = {
  renewal_follow_up: 'Renewal follow-up',
  support_request: 'Support request',
  payment_follow_up: 'Front-desk follow-up',
  general: 'General',
};

export const OPEN_TASK_STATUSES: TaskStatus[] = ['open', 'in_progress', 'escalated'];

/* ------------------------------------------------------------------ */
/* Time helpers                                                        */
/* ------------------------------------------------------------------ */

/** Re-renders every `intervalMs` and returns the current time (for live shift duration). */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** "3h 05m" / "45m". */
export function formatMinutes(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return '—';
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${rest}m`;
  return `${h}h ${String(rest).padStart(2, '0')}m`;
}

export function minutesBetween(fromIso: string, toMs: number): number {
  return Math.max(0, Math.floor((toMs - new Date(fromIso).getTime()) / 60_000));
}

export function firstName(name: string | null | undefined): string {
  return (name ?? '').trim().split(/\s+/)[0] || 'there';
}

/** Long weekday/date line in IST, e.g. "Thursday, 3 December". */
export function todayLine(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long' }).format(now);
}

/** History window shared by Home + Attendance so both read one cached query: this month or the last 30 days, whichever is longer. */
export function historyWindow(today = gymToday()): { from: string; to: string } {
  const monthStart = startOfMonthString(today);
  const thirtyAgo = addDaysToDate(today, -30);
  return { from: monthStart < thirtyAgo ? monthStart : thirtyAgo, to: today };
}

/* ------------------------------------------------------------------ */
/* Today's attendance (split-shift aware)                              */
/* ------------------------------------------------------------------ */

type TodayPayload = AttendanceToday;

export interface TodayAttendance {
  staff: StaffProfile | null;
  shifts: AttendanceRecord[];
  active: AttendanceRecord | null;
  latest: AttendanceRecord | null;
  completed: number;
  splitShifts: boolean;
  canCheckIn: boolean;
  /** Day is marked leave / absent / weekly off by the admin. */
  blockedStatus: AttendanceRecord['status'] | null;
  /** Total recorded minutes today (closed shifts only). */
  recordedMinutes: number;
}

export function normaliseToday(raw: TodayPayload | undefined): TodayAttendance {
  const shifts = [...(raw?.shifts ?? (raw?.record ? [raw.record] : []))].sort((a, b) => (a.check_in_at ?? '').localeCompare(b.check_in_at ?? ''));
  const active = shifts.find((s) => s.check_in_at && !s.check_out_at) ?? null;
  const completed = shifts.filter((s) => s.check_out_at).length;
  const splitShifts = Boolean(raw?.settings?.split_shifts_enabled);
  const blocked = shifts.find((s) => s.status === 'leave' || s.status === 'absent' || s.status === 'weekly_off');
  const maxShifts = splitShifts ? 2 : 1;
  const derivedCanCheckIn = !active && !blocked && shifts.length < maxShifts;
  return {
    staff: raw?.staff ?? null,
    shifts,
    active,
    latest: active ?? shifts[shifts.length - 1] ?? null,
    completed,
    splitShifts,
    canCheckIn: typeof raw?.can_check_in === 'boolean' ? raw.can_check_in : derivedCanCheckIn,
    blockedStatus: blocked?.status ?? null,
    recordedMinutes: shifts.reduce((t, s) => t + (s.worked_minutes ?? 0), 0),
  };
}

export function useTodayAttendance() {
  return useQuery({
    queryKey: staffKeys.today,
    queryFn: async () => normaliseToday(await api.attendance.today()),
    refetchOnWindowFocus: true,
    // Server state is authoritative; never persist/offline-cache attendance.
    staleTime: 15_000,
  });
}

export function useAttendanceHistory() {
  const { from, to } = historyWindow();
  return useQuery({
    queryKey: staffKeys.history(from, to),
    queryFn: () => api.attendance.history(undefined, from, to),
    staleTime: 60_000,
  });
}

/* ------------------------------------------------------------------ */
/* Check-in / check-out with "saved / not saved" confirmation          */
/* ------------------------------------------------------------------ */

export type AttendanceAction = 'check_in' | 'check_out';

export type SaveState =
  | { kind: 'idle' }
  | { kind: 'saved'; action: AttendanceAction; at: string | null }
  | { kind: 'not_saved'; action: AttendanceAction; message: string }
  /** Request failed in transit; we are asking the server what actually happened. */
  | { kind: 'verifying'; action: AttendanceAction }
  /** Could not reach the server to confirm. The action stays locked to avoid a duplicate punch. */
  | { kind: 'unknown'; action: AttendanceAction };

const DEFINITE_REJECTIONS = new Set<string>(['CONFLICT', 'FORBIDDEN', 'VALIDATION', 'UNAUTHENTICATED', 'NOT_FOUND', 'RATE_LIMITED', 'NOT_CONFIGURED']);

interface Snapshot {
  activeId: string | null;
  shiftCount: number;
}

function wasSaved(action: AttendanceAction, before: Snapshot, after: TodayAttendance): { saved: boolean; at: string | null } {
  if (action === 'check_in') {
    const saved = Boolean(after.active) && (after.shifts.length > before.shiftCount || after.active?.id !== before.activeId);
    return { saved, at: after.active?.check_in_at ?? null };
  }
  const previous = after.shifts.find((s) => s.id === before.activeId);
  const saved = Boolean(previous?.check_out_at);
  return { saved, at: previous?.check_out_at ?? null };
}

/**
 * DSD 12.1 / TSD 13.3: timestamps come from the server; a failed write must say clearly whether it was saved and
 * may only be retried after we have confirmed it was NOT saved (duplicate protection). No offline queueing.
 */
export function useAttendanceAction(today: TodayAttendance | undefined) {
  const qc = useQueryClient();
  const online = useOnlineStatus();
  const haptics = useHaptics();
  const lock = useRef(false);
  const snapshot = useRef<Snapshot>({ activeId: null, shiftCount: 0 });
  const [state, setState] = useState<SaveState>({ kind: 'idle' });

  const refreshAll = useCallback(() => {
    void qc.invalidateQueries({ queryKey: staffKeys.historyAll });
  }, [qc]);

  const verify = useCallback(
    async (action: AttendanceAction) => {
      setState({ kind: 'verifying', action });
      try {
        const fresh = normaliseToday(await api.attendance.today());
        qc.setQueryData(staffKeys.today, fresh);
        const result = wasSaved(action, snapshot.current, fresh);
        if (result.saved) {
          setState({ kind: 'saved', action, at: result.at });
          refreshAll();
        } else {
          setState({ kind: 'not_saved', action, message: 'The connection dropped before the server received it. Nothing was recorded — you can try again.' });
        }
      } catch {
        setState({ kind: 'unknown', action });
      }
    },
    [qc, refreshAll],
  );

  const mutation = useMutation({
    mutationFn: (action: AttendanceAction) => (action === 'check_in' ? api.attendance.checkIn() : api.attendance.checkOut()),
    onSuccess: (record, action) => {
      haptics.notify('success');
      const at = action === 'check_in' ? record.check_in_at : record.check_out_at;
      setState({ kind: 'saved', action, at });
      notify.success(action === 'check_in' ? 'Check-in saved' : 'Check-out saved', at ? `Recorded by the server at ${formatTime(at)}` : undefined);
      void qc.invalidateQueries({ queryKey: staffKeys.today });
      refreshAll();
    },
    onError: (error, action) => {
      haptics.notify('error');
      // Only a definite server rejection proves nothing was recorded. Transport failures surface as plain errors
      // or ApiError('UNKNOWN') (supabase-js "Failed to fetch"), so those go through verification instead.
      if (isApiError(error) && DEFINITE_REJECTIONS.has(error.code)) {
        // The server answered: the request was processed and rejected, so nothing new was recorded.
        setState({ kind: 'not_saved', action, message: userMessageForError(error) });
        void qc.invalidateQueries({ queryKey: staffKeys.today });
        return;
      }
      // Network/transport failure: we do not know whether the server saved it. Ask before allowing a retry.
      void verify(action);
    },
    onSettled: () => {
      lock.current = false;
    },
  });

  const run = useCallback(
    (action: AttendanceAction) => {
      if (lock.current || mutation.isPending || !online) return;
      if (state.kind === 'verifying' || state.kind === 'unknown') return;
      lock.current = true;
      snapshot.current = { activeId: today?.active?.id ?? null, shiftCount: today?.shifts.length ?? 0 };
      haptics.impact('medium');
      setState({ kind: 'idle' });
      mutation.mutate(action);
    },
    [haptics, mutation, online, state.kind, today],
  );

  const recheck = useCallback(() => {
    if (state.kind === 'unknown') void verify(state.action);
  }, [state, verify]);

  // Coming back online after an unconfirmed punch: ask the server straight away instead of leaving the
  // button locked until the staff member notices the "Check status" button.
  const stateRef = useRef(state);
  stateRef.current = state;
  const wasOnline = useRef(online);
  useEffect(() => {
    const reconnected = online && !wasOnline.current;
    wasOnline.current = online;
    const current = stateRef.current;
    if (reconnected && current.kind === 'unknown') void verify(current.action);
  }, [online, verify]);

  const busy = mutation.isPending || state.kind === 'verifying';
  const locked = state.kind === 'unknown';
  return { run, recheck, state, busy, locked, online, dismiss: () => setState({ kind: 'idle' }) };
}

/* ------------------------------------------------------------------ */
/* Attendance hero card (Home + Attendance)                            */
/* ------------------------------------------------------------------ */

function actionLabel(action: AttendanceAction) {
  return action === 'check_in' ? 'check-in' : 'check-out';
}

export function SaveStateNotice({ state, onRecheck, onDismiss, busy }: { state: SaveState; onRecheck: () => void; onDismiss: () => void; busy: boolean }) {
  if (state.kind === 'idle') return null;
  const base = 'mt-4 flex items-start gap-3 rounded-2xl p-3 text-sm';
  if (state.kind === 'saved') {
    return (
      <div role="status" aria-live="polite" className={cn(base, 'bg-ink/10 text-ink')}>
        <CheckCircle2 aria-hidden className="mt-0.5 size-5 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{state.action === 'check_in' ? 'Check-in saved' : 'Check-out saved'}</p>
          {state.at && <p className="tabular">Server time {formatTime(state.at)}</p>}
        </div>
        <button type="button" onClick={onDismiss} className="focus-ring -my-2 -mr-2 inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg px-2 text-xs font-semibold underline">
          OK
        </button>
      </div>
    );
  }
  if (state.kind === 'verifying') {
    return (
      <div role="status" aria-live="polite" className={cn(base, 'bg-ink/10 text-ink')}>
        <RefreshCw aria-hidden className="mt-0.5 size-5 shrink-0 animate-spin" />
        <p>
          <span className="font-semibold">Checking with the server…</span> The connection dropped. We are confirming whether your {actionLabel(state.action)} was saved.
        </p>
      </div>
    );
  }
  if (state.kind === 'unknown') {
    return (
      <div role="alert" className={cn(base, 'bg-ink text-fg')}>
        <HelpCircle aria-hidden className="mt-0.5 size-5 shrink-0 text-brand" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">Not confirmed yet</p>
          <p className="text-muted">
            We could not reach the server to confirm your {actionLabel(state.action)}. To avoid a duplicate entry, the button is locked until we can check. Reconnect, then tap “Check status”.
          </p>
          <Button size="sm" variant="secondary" className="mt-2" onClick={onRecheck} loading={busy} leftIcon={<RefreshCw aria-hidden className="size-4" />}>
            Check status
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div role="alert" className={cn(base, 'bg-ink text-fg')}>
      <XCircle aria-hidden className="mt-0.5 size-5 shrink-0 text-danger-fg" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{state.action === 'check_in' ? 'Check-in not saved' : 'Check-out not saved'}</p>
        <p className="text-muted">{state.message}</p>
      </div>
      <button type="button" onClick={onDismiss} className="focus-ring -my-2 -mr-2 inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg px-2 text-xs font-semibold text-muted underline">
        Dismiss
      </button>
    </div>
  );
}

/**
 * The big yellow hero card: current state, live shift timer and the single primary action (DSD 4.3: one primary per view).
 */
export function AttendanceHeroCard({ className }: { className?: string }) {
  const query = useTodayAttendance();
  const today = query.data;
  const action = useAttendanceAction(today);
  const now = useNow(30_000);

  if (query.isPending) {
    return <Skeleton rounded="card" className={cn('h-56 rounded-3xl', className)} />;
  }
  if (query.isError) {
    return (
      <Card className={cn('rounded-3xl', className)}>
        <p className="font-display text-lg font-semibold">Attendance could not be loaded</p>
        <p className="mt-1 text-sm text-muted">{userMessageForError(query.error)}</p>
        <Button className="mt-3" variant="secondary" onClick={() => void query.refetch()} loading={query.isRefetching} leftIcon={<RefreshCw aria-hidden className="size-4" />}>
          Retry
        </Button>
      </Card>
    );
  }

  const t = today!;
  const active = t.active;
  const liveMinutes = active?.check_in_at ? minutesBetween(active.check_in_at, now) : null;
  const dayDone = !active && !t.canCheckIn && t.shifts.length > 0 && !t.blockedStatus;
  const nextShiftNo = t.shifts.length + 1;

  let chip: { status: string; label?: string };
  let headline: string;
  let sub: string;
  if (t.blockedStatus) {
    chip = { status: t.blockedStatus };
    headline = 'No check-in needed today';
    sub = 'Today is marked by the admin. Contact the gym owner if this is wrong.';
  } else if (active) {
    chip = { status: 'checked_in', label: t.splitShifts ? `Checked in · shift ${t.shifts.indexOf(active) + 1}` : undefined };
    headline = formatMinutes(liveMinutes);
    sub = `On shift since ${formatTime(active.check_in_at)}`;
  } else if (dayDone) {
    chip = { status: 'checked_out', label: 'Shift complete' };
    headline = formatMinutes(t.recordedMinutes);
    sub = t.splitShifts ? 'Both shifts are recorded for today.' : 'Today’s shift is recorded.';
  } else if (t.shifts.length > 0) {
    chip = { status: 'checked_out', label: 'Between shifts' };
    headline = formatMinutes(t.recordedMinutes);
    sub = 'Your first shift is recorded. Check in again when your next shift starts.';
  } else {
    chip = { status: 'not_checked_in' };
    headline = 'Not checked in';
    sub = 'Check in when your shift starts. The time is taken from the gym server.';
  }

  const primary: AttendanceAction | null = active ? 'check_out' : t.canCheckIn ? 'check_in' : null;
  const disabled = !action.online || action.locked || action.busy;
  const primaryLabel = primary === 'check_out' ? 'Check out' : t.shifts.length > 0 ? `Check in · shift ${nextShiftNo}` : 'Check in';

  return (
    <section aria-labelledby="attendance-hero-title" className={cn('rounded-3xl bg-brand p-5 text-ink shadow-none', className)}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="attendance-hero-title" className="text-sm font-semibold text-ink/70">
            Today’s attendance
          </h2>
          <span className="mt-1 inline-flex rounded-full bg-ink/90 px-1 py-0.5">
            <StatusChip status={chip.status} kind="attendance" label={chip.label} />
          </span>
        </div>
        <span aria-hidden className="flex size-11 items-center justify-center rounded-full bg-ink text-brand">
          <Timer className="size-5" />
        </span>
      </div>

      <p className="mt-4 font-display text-5xl font-bold leading-none tracking-tight tabular" aria-live="off">
        {headline}
      </p>
      <p className="mt-2 text-sm text-ink/75">{sub}</p>

      {t.shifts.length > 0 && (
        <dl className="mt-4 grid grid-cols-2 gap-2 text-sm">
          {t.shifts.map((s, i) => (
            <div key={s.id} className="col-span-2 flex items-center justify-between rounded-2xl bg-ink/10 px-3 py-2">
              <dt className="font-semibold">{t.splitShifts || t.shifts.length > 1 ? `Shift ${i + 1}` : 'Shift'}</dt>
              <dd className="tabular">
                {formatTime(s.check_in_at)} → {s.check_out_at ? formatTime(s.check_out_at) : 'now'}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {primary && (
        <Button
          size="lg"
          fullWidth
          className="mt-5 h-16 rounded-full bg-ink text-lg text-brand hover:bg-ink/90 active:bg-ink"
          onClick={() => action.run(primary)}
          disabled={disabled}
          loading={action.busy}
          loadingText={primary === 'check_in' ? 'Checking in…' : 'Checking out…'}
          leftIcon={primary === 'check_in' ? <LogIn aria-hidden className="size-5" /> : <LogOut aria-hidden className="size-5" />}
        >
          {primaryLabel}
        </Button>
      )}

      {!action.online && (
        <p role="status" className="mt-3 flex items-center gap-2 text-sm font-semibold">
          <WifiOff aria-hidden className="size-4" /> You’re offline. Attendance can’t be recorded until you reconnect.
        </p>
      )}
      {action.online && primary && !action.locked && action.state.kind === 'idle' && (
        <p className="mt-3 flex items-center gap-2 text-xs text-ink/70">
          <CloudOff aria-hidden className="size-3.5" /> Saved online only — nothing is stored on this phone.
        </p>
      )}

      <SaveStateNotice state={action.state} busy={action.busy} onRecheck={action.recheck} onDismiss={action.dismiss} />
    </section>
  );
}
