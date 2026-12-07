import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { BellRing, CheckCircle2, Flag, Pencil, Plus, RotateCcw, Target, Trash2, Trophy, XCircle } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDate, formatDateTime, gymToday } from '@/lib/dates';
import { useT } from '@/lib/i18n';
import {
  MAX_ACTIVE_GOALS,
  formatGoalNumber,
  formatGoalValue,
  goalTargetLabel,
  lastChangeTowardsTarget,
  nextScheduledReminder,
  reminderSummary,
} from '@/lib/goals';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  IconButton,
  Input,
  LoadingState,
  Notice,
  PageHeader,
  SectionHeader,
  toast,
} from '@/components/ui';
import type { GoalStatus, MemberGoal } from '@/types/goals';
import {
  GOAL_ICON,
  GoalCard,
  GoalFormDialog,
  GoalStatusChip,
  GoalTrendChart,
  ReminderDialog,
  daysLeftLabel,
  useInvalidateGoals,
  useMyGoals,
} from './goal-ui';
import { GradientButton, RingProgress } from '@/components/member-ui';

/** Member page /member/goals: list of goals; `?goal=<id>` opens one goal with check-ins and reminder settings. */
export default function MemberGoals() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const goals = useMyGoals();
  const [creating, setCreating] = useState(false);
  const selectedId = params.get('goal');

  if (goals.isPending) {
    return (
      <>
        <PageHeader title={t('member.goals.title')} />
        <LoadingState label={t('member.goals.loadingYours')} variant="cards" />
      </>
    );
  }
  if (goals.isError) {
    return (
      <>
        <PageHeader title={t('member.goals.title')} />
        <ErrorState error={goals.error} title={t('member.goals.loadErrorYours')} onRetry={() => void goals.refetch()} retrying={goals.isRefetching} />
      </>
    );
  }

  const selected = selectedId ? goals.data.find((g) => g.id === selectedId) : undefined;
  if (selectedId && selected) return <GoalDetail goal={selected} />;

  const active = goals.data.filter((g) => g.status === 'active');
  const finished = goals.data.filter((g) => g.status !== 'active');
  const atLimit = active.length >= MAX_ACTIVE_GOALS;
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <PageHeader
        title={t('member.goals.title')}
        description={t('member.goals.description')}
        actions={
          goals.data.length > 0 ? (
            <Button size="sm" className="rounded-full" onClick={() => setCreating(true)} disabled={atLimit}>
              <Plus aria-hidden className="size-4" /> {t('member.goals.newGoal')}
            </Button>
          ) : undefined
        }
      />
      {selectedId && !selected && <Notice tone="warn">{t('member.goals.unavailable')}</Notice>}
      {atLimit && <Notice tone="info">{t('member.goals.atLimit', { count: MAX_ACTIVE_GOALS })}</Notice>}

      {goals.data.length === 0 ? (
        <EmptyState
          icon={<Target />}
          title={t('member.goals.emptyTitle')}
          description={t('member.goals.emptyHint')}
          action={<Button onClick={() => setCreating(true)}><Plus aria-hidden className="size-4" /> {t('member.goals.newGoal')}</Button>}
          className="rounded-[28px] border border-dashed border-line"
        />
      ) : (
        <>
          <section aria-labelledby="goals-active" className="space-y-3">
            <h2 id="goals-active" className="px-1 text-xs font-semibold uppercase tracking-[0.12em] text-muted">{t('member.goals.active')}</h2>
            {active.length === 0 ? (
              <p className="px-1 text-sm text-muted">{t('member.goals.noActive')}</p>
            ) : (
              <ul className="space-y-3 lg:grid lg:grid-cols-2 lg:gap-3 lg:space-y-0">
                {active.map((g) => <li key={g.id}><GoalCard goal={g} to={`?goal=${g.id}`} /></li>)}
              </ul>
            )}
          </section>
          {finished.length > 0 && (
            <section aria-labelledby="goals-finished" className="space-y-3">
              <h2 id="goals-finished" className="px-1 text-xs font-semibold uppercase tracking-[0.12em] text-muted">{t('member.goals.finished')}</h2>
              <ul className="space-y-3 lg:grid lg:grid-cols-2 lg:gap-3 lg:space-y-0">
                {finished.map((g) => <li key={g.id}><GoalCard goal={g} to={`?goal=${g.id}`} /></li>)}
              </ul>
            </section>
          )}
        </>
      )}
      <GoalFormDialog open={creating} onOpenChange={setCreating} goal={null} onSaved={(g) => setParams({ goal: g.id })} />
    </div>
  );
}

/* ------------------------------------------------------------------ */

function GoalDetail({ goal }: { goal: MemberGoal }) {
  const t = useT();
  const [, setParams] = useSearchParams();
  const [editing, setEditing] = useState(false);
  const [reminders, setReminders] = useState(false);
  const [confirm, setConfirm] = useState<null | 'delete' | 'abandon'>(null);
  const refresh = useInvalidateGoals();
  const Icon = GOAL_ICON[goal.goal_type];

  const status = useMutation({
    mutationFn: (next: GoalStatus) => api.goals.setStatus(goal.id, next),
    onSuccess: (saved) => {
      if (saved.status === 'achieved') toast.success(t('member.goals.achievedToast'), { description: t('member.goals.achievedToastHint') });
      else if (saved.status === 'abandoned') toast.success(t('member.goals.stoppedToast'), { description: t('member.goals.stoppedToastHint') });
      else toast.success(t('member.goals.reopenedToast'));
      refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.goals.remove(goal.id),
    onSuccess: () => {
      toast.success(t('member.goals.deletedToast'));
      refresh();
      setParams({});
    },
  });

  const change = lastChangeTowardsTarget(goal);
  const next = nextScheduledReminder(goal, new Date());
  const left = daysLeftLabel(goal.days_left, t);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <PageHeader
        title={goal.title}
        backTo="/member/goals"
        backLabel={t('member.goals.allGoals')}
        meta={<GoalStatusChip status={goal.status} />}
        actions={
          <IconButton label={t('member.goals.editGoal')} icon={<Pencil aria-hidden className="size-4" />} variant="outline" onClick={() => setEditing(true)} />
        }
      />

      {goal.status === 'achieved' && (
        <section aria-label={t('member.goals.achievedToast')} className="relative overflow-hidden rounded-card bg-member-glow p-6 text-ink">
          <div aria-hidden className="pointer-events-none absolute -right-8 -top-8 size-36 rounded-full bg-white/30 blur-2xl" />
          <Trophy aria-hidden className="relative size-10" />
          <p className="relative mt-3 font-display text-2xl font-bold">{t('member.goals.achievedToast')}</p>
          <p className="relative mt-1 text-sm font-medium text-ink/80">
            {goal.achieved_at ? t('member.goals.reachedOn', { target: goalTargetLabel(goal), date: formatDate(goal.achieved_at) }) : t('member.goals.reached', { target: goalTargetLabel(goal) })}
          </p>
        </section>
      )}
      {goal.status === 'active' && goal.reached && (
        <Notice
          tone="positive"
          title={t('member.goals.hitTarget')}
          action={<Button size="sm" onClick={() => status.mutate('achieved')} loading={status.isPending}>{t('member.goals.markAchieved')}</Button>}
        >
          {t('member.goals.hitTargetHint')}
        </Notice>
      )}

      <section aria-label={t('member.goals.progress')} className="rounded-card border border-white/[0.07] bg-surface p-5">
        {/* Reference design: one big yellow ring on a dark track, the percentage in the centre. */}
        <div className="flex justify-center pb-5 pt-2">
          <RingProgress
            pct={goal.progress_pct}
            tone={goal.reached || goal.status === 'achieved' ? 'positive' : 'accent'}
            label={t('member.goals.progress')}
            valueText={`${goal.progress_pct}%`}
            caption={t('member.ui.progressLabel')}
          />
        </div>
        <dl className="grid grid-cols-3 gap-2 text-center">
          {[
            [t('member.goals.start'), formatGoalNumber(goal.start_value)],
            [t('member.goals.now'), formatGoalNumber(goal.current_value)],
            [t('member.goals.target'), formatGoalNumber(goal.target_value)],
          ].map(([label, value]) => (
            <div key={label} className="min-w-0 rounded-2xl bg-surface-sunken px-2 py-3">
              <dt className="text-xs text-muted">{label}</dt>
              <dd className="mt-0.5 font-display text-xl font-semibold tabular">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-center text-xs text-muted">
          <Icon aria-hidden className="mr-1 inline size-3.5" />
          {goal.goal_type === 'attendance' ? t('member.goals.workoutsAWeek') : goal.unit}
          {left ? ` · ${left}` : ''}
          {change !== null ? ` · ${t('member.goals.lastChange', { change: `${change >= 0 ? '+' : ''}${formatGoalNumber(change)}` })}` : ''}
        </p>
      </section>

      <GoalTrendChart goal={goal} />

      {goal.status === 'active' ? <CheckinForm goal={goal} /> : null}

      <section aria-labelledby="goal-history">
        <SectionHeader title={<span id="goal-history">{t('member.goals.checkins')}</span>} />
        <CheckinHistory goal={goal} />
      </section>

      <section aria-labelledby="goal-reminders" className="rounded-card border border-white/[0.07] bg-surface p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="goal-reminders" className="flex items-center gap-2 font-display text-lg font-semibold"><BellRing aria-hidden className="size-5" /> {t('member.goals.reminders')}</h2>
            <p className="mt-1 text-sm">{reminderSummary(goal.reminder)}</p>
            <ul className="mt-1 space-y-0.5 text-xs text-muted">
              {next && <li>{t('member.goals.nextReminder', { date: formatDateTime(next.toISOString()) })}</li>}
              {goal.reminder.deadline_nudges && goal.target_date && <li>{t('member.goals.deadlineNudges', { date: formatDate(goal.target_date) })}</li>}
              {goal.reminder.stale_after_days > 0 && <li>{t('member.goals.staleNudge', { count: goal.reminder.stale_after_days })}</li>}
              {(goal.reminder.whatsapp || goal.reminder.email) && (
                <li>{goal.reminder.whatsapp && goal.reminder.email ? t('member.goals.copiesBoth') : goal.reminder.whatsapp ? t('member.goals.copiesWhatsapp') : t('member.goals.copiesEmail')}</li>
              )}
              {goal.status !== 'active' && <li>{goal.status === 'achieved' ? t('member.goals.pausedAchieved') : t('member.goals.pausedStopped')}</li>}
            </ul>
          </div>
          <Button size="sm" variant="secondary" onClick={() => setReminders(true)}>{t('member.body.change')}</Button>
        </div>
      </section>

      {goal.note && (
        <section aria-label={t('member.body.note')} className="rounded-[24px] border border-line p-4 text-sm">
          <p className="mb-1 text-xs font-semibold uppercase tracking-[0.12em] text-muted">{t('member.body.note')}</p>
          <p className="whitespace-pre-line">{goal.note}</p>
        </section>
      )}

      <div className="flex flex-wrap gap-2">
        {goal.status === 'active' ? (
          <>
            <Button variant="secondary" onClick={() => status.mutate('achieved')} loading={status.isPending && status.variables === 'achieved'}>
              <CheckCircle2 aria-hidden className="size-4" /> {t('member.goals.markAchieved')}
            </Button>
            <Button variant="ghost" onClick={() => setConfirm('abandon')}><XCircle aria-hidden className="size-4" /> {t('member.goals.stopGoal')}</Button>
          </>
        ) : (
          <Button variant="secondary" onClick={() => status.mutate('active')} loading={status.isPending}><RotateCcw aria-hidden className="size-4" /> {t('member.goals.reopenGoal')}</Button>
        )}
        <Button variant="ghost" className="text-danger-fg" onClick={() => setConfirm('delete')}><Trash2 aria-hidden className="size-4" /> {t('member.body.delete')}</Button>
      </div>
      <p className="text-xs text-muted"><Flag aria-hidden className="mr-1 inline size-3.5" />{goal.target_date ? t('member.goals.startedWithTarget', { start: formatDate(goal.start_date), target: formatDate(goal.target_date) }) : t('member.goals.started', { start: formatDate(goal.start_date) })}</p>

      <GoalFormDialog open={editing} onOpenChange={setEditing} goal={goal} />
      <ReminderDialog goal={goal} open={reminders} onOpenChange={setReminders} />
      <ConfirmDialog
        open={confirm === 'abandon'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={t('member.goals.stopTitle')}
        description={t('member.goals.stopBody')}
        confirmLabel={t('member.goals.stopConfirm')}
        onConfirm={async () => {
          await status.mutateAsync('abandoned');
        }}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={t('member.goals.deleteTitle')}
        description={t('member.goals.deleteBody')}
        confirmLabel={t('member.goals.deleteConfirm')}
        destructive
        requireReason={false}
        onConfirm={async () => {
          await remove.mutateAsync();
        }}
      />
    </div>
  );
}

function CheckinForm({ goal }: { goal: MemberGoal }) {
  const t = useT();
  const today = gymToday();
  const [date, setDate] = useState(today);
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const refresh = useInvalidateGoals();
  const save = useMutation({
    mutationFn: () => {
      const n = Number(value.trim());
      if (!value.trim() || !Number.isFinite(n) || n < 0) {
        setError(goal.goal_type === 'attendance' ? t('member.goals.enterWorkouts') : t('member.goals.enterNumber'));
        throw Object.assign(new Error('invalid'), { invalid: true });
      }
      return api.goals.saveCheckin(goal.id, { checkin_date: date, value: n, note: note.trim() || null });
    },
    meta: { silentError: true },
    onSuccess: (saved) => {
      toast.success(t('member.goals.loggedToast'), { description: saved.reached ? t('member.goals.reachedTarget') : t('member.goals.pctOfWay', { pct: saved.progress_pct }) });
      setValue('');
      setNote('');
      setError(null);
      refresh();
    },
  });
  const serverError = save.isError && !(save.error as { invalid?: boolean }).invalid ? save.error : null;
  const label = goal.goal_type === 'weight' ? t('member.body.weight') : goal.goal_type === 'attendance' ? t('member.goals.workoutsThisWeek') : t('member.goals.progressUnit', { unit: goal.unit });
  return (
    <form
      noValidate
      aria-label={t('member.goals.logProgress')}
      className="space-y-3 rounded-card border border-white/[0.07] bg-surface p-5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h2 className="font-display text-lg font-semibold">{t('member.goals.logProgress')}</h2>
      {serverError && <Notice tone="danger">{userMessageForError(serverError)}</Notice>}
      <div className="grid grid-cols-2 gap-3">
        <Input
          label={label}
          inputMode={goal.goal_type === 'attendance' ? 'numeric' : 'decimal'}
          rightAdornment={<span className="text-xs">{goal.goal_type === 'weight' ? 'kg' : goal.goal_type === 'attendance' ? '' : goal.unit}</span>}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          error={error}
          required
        />
        <Input label={t('member.body.date')} type="date" min={goal.start_date} max={today} value={date} onChange={(e) => setDate(e.target.value || today)} />
      </div>
      <Input label={t('member.body.note')} optional maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('member.goals.howDidItGo')} />
      <p className="text-xs text-muted">{t('member.goals.oneEntryPerDay')}</p>
      <GradientButton type="submit" disabled={save.isPending}>{t('member.goals.saveProgress')}</GradientButton>
    </form>
  );
}

function CheckinHistory({ goal }: { goal: MemberGoal }) {
  const t = useT();
  const refresh = useInvalidateGoals();
  const remove = useMutation({
    mutationFn: (id: string) => api.goals.removeCheckin(id),
    onSuccess: () => {
      toast.success(t('member.goals.checkinRemoved'));
      refresh();
    },
  });
  const rows = [...goal.checkins].reverse();
  if (rows.length === 0) {
    return <p className="rounded-[24px] border border-dashed border-line p-4 text-sm text-muted">{t('member.goals.noCheckins', { value: formatGoalValue(goal, goal.start_value), date: formatDate(goal.start_date) })}</p>;
  }
  return (
    <ul aria-label={t('member.goals.checkinHistory')} className="divide-y divide-line overflow-hidden rounded-card border border-white/[0.07] bg-surface">
      {rows.map((c) => (
        <li key={c.id} className="flex min-h-14 items-center gap-3 px-4 py-2.5">
          <span className="min-w-0 flex-1">
            <span className="block font-semibold tabular">{formatGoalValue(goal, c.value)}</span>
            <span className="block text-xs text-muted"><span className="tabular">{formatDate(c.checkin_date)}</span>{c.note ? ` · ${c.note}` : ''}</span>
          </span>
          {goal.status === 'active' && (
            <IconButton
              label={t('member.goals.removeCheckin', { date: formatDate(c.checkin_date) })}
              icon={<Trash2 aria-hidden className="size-4" />}
              onClick={() => remove.mutate(c.id)}
              loading={remove.isPending && remove.variables === c.id}
            />
          )}
        </li>
      ))}
      {goal.checkin_count > goal.checkins.length && (
        <li className="px-4 py-2 text-xs text-muted">{t('member.goals.showingLatest', { shown: goal.checkins.length, total: goal.checkin_count })}</li>
      )}
    </ul>
  );
}
