/**
 * Shared pieces of the member goals feature (/member/goals): query keys, goal cards, the create/edit dialog,
 * reminder settings, progress chart and the Home card. Text comes from the `member.goals` i18n namespace.
 */
import { useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Dumbbell, Scale, Target, Trophy } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDate, gymToday } from '@/lib/dates';
import { T, intlLocale, translate, useLanguage, useT, type TFunction, type TKey } from '@/lib/i18n';
import { weekdayName } from '@/components/timetable/timetable-ui';
import {
  DEFAULT_REMINDER,
  formatGoalNumber,
  formatGoalValue,
  goalTargetLabel,
  goalTrend,
  quarterHourTimes,
  formatReminderTime,
  reminderSummary,
  toQuarterHour,
} from '@/lib/goals';
import {
  Button,
  Chip,
  Dialog,
  Input,
  Notice,
  ProgressBar,
  Select,
  Switch,
  Textarea,
  cn,
  toast,
} from '@/components/ui';
import type { GoalInput, GoalReminderSettings, GoalStatus, GoalType, MemberGoal } from '@/types/goals';

export const goalKeys = {
  mine: ['goals', 'me'] as const,
  member: (memberId: string) => ['goals', 'member', memberId] as const,
  notifications: ['goal-notifications'] as const,
};

export function useMyGoals() {
  return useQuery({ queryKey: goalKeys.mine, queryFn: () => api.goals.mine() });
}

/** Refreshes everything that shows goals after a change. */
export function useInvalidateGoals() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: goalKeys.mine });
    void qc.invalidateQueries({ queryKey: goalKeys.notifications });
  };
}

export const GOAL_ICON: Record<GoalType, typeof Scale> = { weight: Scale, attendance: Dumbbell, custom: Target };

const STATUS_LABEL = { active: 'member.goals.status.active', achieved: 'member.goals.status.achieved', abandoned: 'member.goals.status.abandoned' } as const satisfies Record<GoalStatus, TKey>;
const STATUS_TONE: Record<GoalStatus, 'info' | 'positive' | 'neutral'> = { active: 'info', achieved: 'positive', abandoned: 'neutral' };

export function GoalStatusChip({ status }: { status: GoalStatus }) {
  const t = useT();
  return <Chip tone={STATUS_TONE[status]}>{t(STATUS_LABEL[status])}</Chip>;
}

export function daysLeftLabel(days: number | null, t: TFunction = translate): string | null {
  if (days === null) return null;
  if (days < 0) return t('member.goals.daysPast', { count: Math.abs(days) });
  if (days === 0) return t('member.goals.targetToday');
  return t('member.goals.daysLeft', { count: days });
}

/* ------------------------------------------------------------------ */
/* Cards                                                               */
/* ------------------------------------------------------------------ */

export function GoalProgress({ goal, size = 'md' }: { goal: MemberGoal; size?: 'sm' | 'md' }) {
  const t = useT();
  return (
    <ProgressBar
      value={goal.progress_pct}
      tone={goal.status === 'achieved' || goal.reached ? 'positive' : 'accent'}
      label={t('member.goals.titleProgress', { title: goal.title })}
      valueText={`${goal.progress_pct}%`}
      size={size}
    />
  );
}

/** One goal in a list. `to` makes it a link (member app); without it the card is read-only (staff view). */
export function GoalCard({ goal, to }: { goal: MemberGoal; to?: string }) {
  const t = useT();
  const Icon = GOAL_ICON[goal.goal_type];
  const left = goal.status === 'active' ? daysLeftLabel(goal.days_left, t) : null;
  const body = (
    <>
      <div className="flex items-start gap-3">
        <span aria-hidden className={cn('flex size-11 shrink-0 items-center justify-center rounded-2xl',
          goal.status === 'achieved' ? 'bg-mint/20 text-positive-fg' : 'bg-brand/15 text-brand')}>
          {goal.status === 'achieved' ? <Trophy className="size-5" /> : <Icon className="size-5" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-display text-[17px] font-semibold leading-tight">{goal.title}</span>
            {goal.status !== 'active' && <GoalStatusChip status={goal.status} />}
          </span>
          <span className="mt-0.5 block text-sm text-muted">
            <T k="member.goals.nowTarget" values={{ now: <span className="tabular">{formatGoalValue(goal, goal.current_value)}</span>, target: <span className="tabular">{goalTargetLabel(goal)}</span> }} />
          </span>
        </span>
        <span className="font-display text-lg font-bold tabular">{goal.progress_pct}%</span>
      </div>
      <GoalProgress goal={goal} size="sm" />
      {(left || goal.status === 'active') && (
        <span className="flex flex-wrap gap-1.5 text-xs text-muted">
          {left && <Chip tone={goal.days_left !== null && goal.days_left < 0 ? 'warn' : 'neutral'}>{left}</Chip>}
          {goal.status === 'active' && <Chip tone="neutral">{reminderSummary(goal.reminder)}</Chip>}
        </span>
      )}
    </>
  );
  const className = 'flex flex-col gap-3 rounded-[24px] border border-white/5 bg-surface p-4';
  if (!to) return <div className={className}>{body}</div>;
  return (
    <Link to={to} className={cn(className, 'focus-ring transition-colors hover:bg-surface-raised')} aria-label={t('member.goals.cardAria', { title: goal.title, pct: goal.progress_pct })}>
      {body}
    </Link>
  );
}

/** Member Home: the leading active goal, or a prompt to set one. Hidden while loading or on error. */
export function GoalsHomeCard() {
  const t = useT();
  const goals = useMyGoals();
  if (goals.isPending || goals.isError) return null;
  const active = goals.data.filter((g) => g.status === 'active');
  const top = [...active].sort((a, b) => b.progress_pct - a.progress_pct)[0];
  return (
    <Link
      to={top ? `/member/goals?goal=${top.id}` : '/member/goals'}
      className="focus-ring flex items-center gap-4 rounded-[28px] border border-white/5 bg-surface p-5 transition-colors hover:bg-surface-raised"
      aria-label={top ? t('member.goals.homeAria', { title: top.title, pct: top.progress_pct }) : t('member.goals.setGoal')}
    >
      <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-teal/15 text-info-fg"><Target className="size-6" /></span>
      {top ? (
        <span className="min-w-0 flex-1 space-y-2">
          <span className="block">
            <span className="block truncate font-display text-lg font-semibold">{top.title}</span>
            <span className="block text-sm text-muted">
              {t('member.goals.pctThere', { pct: top.progress_pct })}{active.length > 1 ? ` · ${t('member.goals.activeCount', { count: active.length })}` : ''}
            </span>
          </span>
          <GoalProgress goal={top} size="sm" />
        </span>
      ) : (
        <span className="min-w-0 flex-1">
          <span className="block font-display text-lg font-semibold">{t('member.goals.setGoal')}</span>
          <span className="block text-sm text-muted">{t('member.goals.setGoalHint')}</span>
        </span>
      )}
      <ArrowRight aria-hidden className="size-5 shrink-0 text-muted" />
    </Link>
  );
}

/* ------------------------------------------------------------------ */
/* Trend chart (small inline SVG; no axes needed on a phone)           */
/* ------------------------------------------------------------------ */

export function GoalTrendChart({ goal }: { goal: MemberGoal }) {
  const t = useT();
  const points = goalTrend(goal);
  if (points.length < 2) return null;
  const values = [...points.map((p) => p.value), goal.target_value];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const w = 300;
  const h = 96;
  const pad = 8;
  const x = (i: number) => pad + (i * (w - pad * 2)) / (points.length - 1);
  const y = (v: number) => pad + (h - pad * 2) * (1 - (v - min) / span);
  const path = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const first = points[0]!;
  const last = points[points.length - 1]!;
  return (
    <figure className="rounded-[24px] border border-white/5 bg-surface p-4">
      <figcaption className="mb-2 flex items-center justify-between text-xs text-muted">
        <span>{t('member.goals.overTime')}</span>
        <span className="tabular">{formatDate(first.date, 'dd MMM')} – {formatDate(last.date, 'dd MMM')}</span>
      </figcaption>
      <svg viewBox={`0 0 ${w} ${h}`} className="h-24 w-full" role="img"
        aria-label={t('member.goals.trendAria', { from: formatGoalValue(goal, first.value), to: formatGoalValue(goal, last.value), target: goalTargetLabel(goal) })}>
        <line x1={pad} x2={w - pad} y1={y(goal.target_value)} y2={y(goal.target_value)} className="stroke-mint" strokeDasharray="4 4" strokeWidth={1.5} />
        <path d={path} fill="none" className="stroke-brand" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
        {points.map((p, i) => <circle key={p.date} cx={x(i)} cy={y(p.value)} r={3} className="fill-brand" />)}
      </svg>
      <p className="mt-1 text-xs text-muted">{t('member.goals.dashed')}</p>
    </figure>
  );
}

/* ------------------------------------------------------------------ */
/* Reminder settings                                                   */
/* ------------------------------------------------------------------ */

const STALE_OPTIONS = [0, 3, 5, 7, 10, 14, 21, 30];

export function ReminderFields({ value, onChange }: { value: GoalReminderSettings; onChange: (next: GoalReminderSettings) => void }) {
  const t = useT();
  const locale = intlLocale(useLanguage());
  const id = useId();
  const set = (patch: Partial<GoalReminderSettings>) => onChange({ ...value, ...patch });
  const times = useMemo(quarterHourTimes, []);
  return (
    <div className="space-y-4">
      <fieldset>
        <legend className="mb-2 text-sm font-medium">{t('member.goals.remindMe')}</legend>
        <div role="radiogroup" className="grid grid-cols-3 gap-2">
          {(['off', 'daily', 'weekly'] as const).map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={value.frequency === f}
              onClick={() => set({ frequency: f, weekdays: f === 'weekly' && value.weekdays.length === 0 ? [1] : value.weekdays })}
              className={cn('focus-ring min-h-11 rounded-2xl border text-sm font-semibold',
                value.frequency === f ? 'border-brand bg-brand text-ink' : 'border-line bg-surface text-muted hover:text-fg')}
            >
              {f === 'off' ? t('member.goals.freqOff') : f === 'daily' ? t('member.goals.freqDaily') : t('member.goals.freqWeekly')}
            </button>
          ))}
        </div>
      </fieldset>
      {value.frequency === 'weekly' && (
        <fieldset>
          <legend className="mb-2 text-sm font-medium">{t('member.goals.days')}</legend>
          <div className="flex flex-wrap gap-2">
            {[0, 1, 2, 3, 4, 5, 6].map((day) => {
              const label = weekdayName(day, 'short', locale);
              const on = value.weekdays.includes(day);
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={on}
                  onClick={() => set({ weekdays: on ? value.weekdays.filter((d) => d !== day) : [...value.weekdays, day].sort((a, b) => a - b) })}
                  className={cn('focus-ring min-h-11 min-w-11 rounded-full border px-3 text-sm font-semibold',
                    on ? 'border-brand bg-brand text-ink' : 'border-line bg-surface text-muted hover:text-fg')}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </fieldset>
      )}
      <Select
        id={`${id}-time`}
        label={t('member.goals.time')}
        hint={value.frequency === 'off' ? t('member.goals.timeHint') : undefined}
        value={toQuarterHour(value.time)}
        onChange={(e) => set({ time: e.target.value })}
        options={times.map((time) => ({ value: time, label: formatReminderTime(time) }))}
      />
      <Switch
        label={t('member.goals.deadlineLabel')}
        description={t('member.goals.deadlineHint')}
        checked={value.deadline_nudges}
        onChange={(e) => set({ deadline_nudges: e.target.checked })}
      />
      <Select
        id={`${id}-stale`}
        label={t('member.goals.staleLabel')}
        value={String(value.stale_after_days)}
        onChange={(e) => set({ stale_after_days: Number(e.target.value) })}
        options={STALE_OPTIONS.map((d) => ({ value: String(d), label: d === 0 ? t('member.goals.never') : t('member.goals.nDays', { count: d }) }))}
      />
      <div className="rounded-2xl border border-line p-3">
        <p className="text-sm font-medium">{t('member.goals.inAppNote')}</p>
        <p className="mt-0.5 text-xs text-muted">{t('member.goals.copiesNote')}</p>
        <Switch label={t('member.goals.alsoWhatsapp')} checked={value.whatsapp} onChange={(e) => set({ whatsapp: e.target.checked })} />
        <Switch label={t('member.goals.alsoEmail')} checked={value.email} onChange={(e) => set({ email: e.target.checked })} />
      </div>
    </div>
  );
}

export function ReminderDialog({ goal, open, onOpenChange }: { goal: MemberGoal; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const [value, setValue] = useState<GoalReminderSettings>(goal.reminder);
  const refresh = useInvalidateGoals();
  useEffect(() => {
    if (open) setValue(goal.reminder);
  }, [open, goal.reminder]);
  const save = useMutation({
    mutationFn: () => api.goals.save(goal.id, { reminder: { ...value, time: toQuarterHour(value.time) } }),
    meta: { silentError: true },
    onSuccess: (saved) => {
      toast.success(t('member.goals.remindersSaved'), { description: reminderSummary(saved.reminder) });
      refresh();
      onOpenChange(false);
    },
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('member.goals.reminderDialog')}
      description={goal.title}
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>{t('member.goals.saveReminders')}</Button>
        </>
      }
    >
      <div className="space-y-4">
        {save.isError && <Notice tone="danger">{userMessageForError(save.error)}</Notice>}
        <ReminderFields value={value} onChange={setValue} />
      </div>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Create / edit goal                                                  */
/* ------------------------------------------------------------------ */

interface FormValues {
  goal_type: GoalType;
  title: string;
  unit: string;
  start_value: string;
  target_value: string;
  target_date: string;
  note: string;
}

const TYPE_LABEL = {
  weight: 'member.goals.type.weight',
  attendance: 'member.goals.type.attendance',
  custom: 'member.goals.type.custom',
} as const satisfies Record<GoalType, TKey>;

const TYPE_HINT = {
  weight: 'member.goals.type.weightHint',
  attendance: 'member.goals.type.attendanceHint',
  custom: 'member.goals.type.customHint',
} as const satisfies Record<GoalType, TKey>;

function initialValues(goal: MemberGoal | null): FormValues {
  return {
    goal_type: goal?.goal_type ?? 'weight',
    title: goal?.title ?? '',
    unit: goal?.goal_type === 'custom' ? goal.unit : '',
    start_value: goal ? formatGoalNumber(goal.start_value) : '',
    target_value: goal ? formatGoalNumber(goal.target_value) : '',
    target_date: goal?.target_date ?? '',
    note: goal?.note ?? '',
  };
}

function toNumber(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : Number.NaN;
}

/** Builds the API payload; returns field errors for obviously wrong input (the server re-validates everything). */
export function buildGoalInput(values: FormValues, creating: boolean): { input: GoalInput; errors: Partial<Record<keyof FormValues, string>> } {
  const errors: Partial<Record<keyof FormValues, string>> = {};
  const target = toNumber(values.target_value);
  const start = toNumber(values.start_value);
  if (target === null) errors.target_value = translate('member.goals.errTarget');
  else if (Number.isNaN(target) || target <= 0) errors.target_value = translate('member.goals.errAboveZero');
  if (start !== null && Number.isNaN(start)) errors.start_value = translate('member.goals.enterNumber');
  if (values.goal_type === 'custom') {
    if (!values.title.trim()) errors.title = translate('member.goals.errName');
    if (!values.unit.trim()) errors.unit = translate('member.goals.errUnit');
  }
  const input: GoalInput = {
    title: values.title.trim(),
    target_value: target ?? undefined,
    target_date: values.target_date || null,
    note: values.note.trim() || null,
  };
  if (creating) input.goal_type = values.goal_type;
  if (values.goal_type === 'custom') input.unit = values.unit.trim();
  if (values.goal_type !== 'attendance') input.start_value = start;
  return { input, errors };
}

export function GoalFormDialog({
  open,
  onOpenChange,
  goal,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Null to create a goal. */
  goal: MemberGoal | null;
  onSaved?: (goal: MemberGoal) => void;
}) {
  const t = useT();
  const creating = !goal;
  const [values, setValues] = useState<FormValues>(() => initialValues(goal));
  const [reminder, setReminder] = useState<GoalReminderSettings>(DEFAULT_REMINDER);
  const [errors, setErrors] = useState<Partial<Record<keyof FormValues, string>>>({});
  const refresh = useInvalidateGoals();
  const today = gymToday();
  // Weight goals start from the latest BMI & body entry when there is one (section 11.10).
  const latestBody = useQuery({ queryKey: ['body-latest', 'me'], queryFn: () => api.body.latest(), enabled: open && creating, retry: false });

  useEffect(() => {
    if (!open) return;
    setValues(initialValues(goal));
    setReminder(DEFAULT_REMINDER);
    setErrors({});
  }, [open, goal]);
  useEffect(() => {
    const kg = latestBody.data?.weight_kg;
    if (creating && kg && values.goal_type === 'weight' && !values.start_value) setValues((v) => ({ ...v, start_value: formatGoalNumber(kg) }));
  }, [creating, latestBody.data, values.goal_type, values.start_value]);

  const save = useMutation({
    mutationFn: () => {
      const { input, errors: found } = buildGoalInput(values, creating);
      if (Object.keys(found).length > 0) {
        setErrors(found);
        throw Object.assign(new Error('invalid'), { invalid: true });
      }
      if (creating) input.reminder = { ...reminder, time: toQuarterHour(reminder.time) };
      return api.goals.save(goal?.id ?? null, input);
    },
    meta: { silentError: true },
    onSuccess: (saved) => {
      toast.success(creating ? t('member.goals.created') : t('member.goals.saved'), { description: saved.title });
      refresh();
      onOpenChange(false);
      onSaved?.(saved);
    },
  });
  const serverError = save.isError && !(save.error as { invalid?: boolean }).invalid ? save.error : null;
  const set = (key: keyof FormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setValues((v) => ({ ...v, [key]: e.target.value }));
    setErrors((er) => ({ ...er, [key]: undefined }));
  };
  const unitLabel = values.goal_type === 'weight' ? 'kg' : values.goal_type === 'attendance' ? t('member.goals.aWeek') : values.unit.trim() || t('member.goals.units');

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={creating ? t('member.goals.newGoal') : t('member.goals.editGoal')}
      size="md"
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="goal-form" loading={save.isPending}>{creating ? t('member.goals.createGoal') : t('member.goals.saveGoal')}</Button>
        </>
      }
    >
      <form
        id="goal-form"
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {serverError && <Notice tone="danger">{userMessageForError(serverError)}</Notice>}
        {creating && (
          <fieldset>
            <legend className="mb-2 text-sm font-medium">{t('member.goals.typeLegend')}</legend>
            <div role="radiogroup" className="grid gap-2">
              {(['weight', 'attendance', 'custom'] as const).map((type) => {
                const Icon = GOAL_ICON[type];
                const on = values.goal_type === type;
                return (
                  <button
                    key={type}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => setValues((v) => ({ ...v, goal_type: type }))}
                    className={cn('focus-ring flex min-h-14 items-center gap-3 rounded-2xl border px-3 text-left',
                      on ? 'border-brand bg-brand/10' : 'border-line bg-surface hover:bg-surface-raised')}
                  >
                    <Icon aria-hidden className={cn('size-5 shrink-0', on ? 'text-brand' : 'text-muted')} />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold">{t(TYPE_LABEL[type])}</span>
                      <span className="block text-xs text-muted">{t(TYPE_HINT[type])}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </fieldset>
        )}
        <Input
          label={t('member.goals.goalName')}
          optional={values.goal_type !== 'custom'}
          placeholder={values.goal_type === 'weight' ? t('member.goals.namePhWeight') : values.goal_type === 'attendance' ? t('member.goals.namePhAttendance') : t('member.goals.namePhCustom')}
          maxLength={80}
          value={values.title}
          onChange={set('title')}
          error={errors.title}
        />
        {values.goal_type === 'custom' && (
          <Input label={t('member.goals.unit')} placeholder={t('member.goals.unitPh')} maxLength={20} value={values.unit} onChange={set('unit')} error={errors.unit} />
        )}
        <div className="grid grid-cols-2 gap-3">
          {values.goal_type !== 'attendance' && (
            <Input
              label={values.goal_type === 'weight' ? t('member.goals.currentWeight') : t('member.goals.startingPoint')}
              hint={values.goal_type === 'weight' && creating && latestBody.data ? t('member.goals.fromBody') : undefined}
              inputMode="decimal"
              rightAdornment={<span className="text-xs">{unitLabel}</span>}
              value={values.start_value}
              onChange={set('start_value')}
              error={errors.start_value}
              optional={values.goal_type === 'custom'}
            />
          )}
          <Input
            label={values.goal_type === 'attendance' ? t('member.goals.type.attendance') : t('member.goals.target')}
            inputMode={values.goal_type === 'attendance' ? 'numeric' : 'decimal'}
            rightAdornment={<span className="text-xs">{unitLabel}</span>}
            value={values.target_value}
            onChange={set('target_value')}
            error={errors.target_value}
            required
          />
        </div>
        <Input label={t('member.goals.targetDate')} optional type="date" min={today} value={values.target_date} onChange={set('target_date')} />
        <Textarea label={t('member.body.note')} optional rows={2} maxLength={500} placeholder={t('member.goals.notePh')} value={values.note} onChange={set('note')} />
        {creating && (
          <section aria-label={t('member.goals.reminders')} className="space-y-3 border-t border-line pt-4">
            <h3 className="font-display text-base font-semibold">{t('member.goals.reminders')}</h3>
            <ReminderFields value={reminder} onChange={setReminder} />
          </section>
        )}
      </form>
    </Dialog>
  );
}

/** Read-only goal list for admin/staff member views. */
export function GoalsReadOnlyList({ goals, hiddenCount }: { goals: MemberGoal[]; hiddenCount: number }) {
  const t = useT();
  return (
    <div className="space-y-3">
      {hiddenCount > 0 && (
        <Notice tone="info" title={t('member.goals.hiddenTitle')}>
          {t('member.goals.hiddenBody', { count: hiddenCount })}
        </Notice>
      )}
      {goals.length === 0 ? (
        <p className="text-sm text-muted">{hiddenCount > 0 ? t('member.goals.noOther') : t('member.goals.noneSet')}</p>
      ) : (
        <ul className="space-y-3">
          {goals.map((g) => (
            <li key={g.id}>
              <GoalCard goal={g} />
              <p className="mt-1 px-2 text-xs text-muted">
                {t('member.goals.startedOn', { date: formatDate(g.start_date) })}
                {g.target_date ? ` · ${t('member.goals.targetDateOn', { date: formatDate(g.target_date) })}` : ''}
                {g.last_checkin_date ? ` · ${t('member.goals.lastLogged', { date: formatDate(g.last_checkin_date) })}` : ` · ${t('member.goals.nothingLogged')}`}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
