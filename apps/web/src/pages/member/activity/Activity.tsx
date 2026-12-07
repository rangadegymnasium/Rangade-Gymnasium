import type React from 'react';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Droplet, Footprints, GlassWater, HeartPulse, Lock, Pencil, Settings2, Target, Undo2 } from 'lucide-react';
import { api } from '@/lib/api/client';
import { isApiError, userMessageForError } from '@/lib/api/errors';
import { addDaysToDate, formatDate, formatTime, gymToday } from '@/lib/dates';
import { formatNumber, useT } from '@/lib/i18n';
import {
  ACTIVITY_LIMITS,
  WATER_BOTTLE_ML,
  WATER_GLASS_ML,
  buildSeries,
  goalPercent,
  lastDays,
  parseWholeNumber,
  peekWaterUndo,
  stepsToKm,
} from '@/lib/activity';
import * as health from '@/lib/health';
import { openExternalUrl } from '@/app/app-update';
import {
  Button,
  Dialog,
  ErrorState,
  Input,
  Notice,
  PageHeader,
  PermissionDenied,
  ProgressBar,
  ProgressRing,
  Select,
  Skeleton,
  toast,
} from '@/components/ui';
import { WaterSparkline, WeeklyStepBars, weekdayShort } from '@/components/activity/ActivityCards';
import {
  activityKeys,
  useActivityWeek,
  useAddWater,
  useConnectHealth,
  useHealthStatus,
  useLiveSteps,
  useUndoWater,
  type HealthStatus,
} from '@/components/activity/activity-hooks';
import type { ActivityGoals } from '@/types/activity';

const panel = 'rounded-[28px] border border-white/5 bg-surface p-5 sm:p-6';

/** Member page /member/activity: live steps from the phone's health app, weekly history, water log, goals. */
export default function MemberActivity() {
  const t = useT();
  const week = useActivityWeek();
  const status = useHealthStatus();
  const live = useLiveSteps(status.data);
  const [manualOpen, setManualOpen] = useState(false);
  const [goalsOpen, setGoalsOpen] = useState(false);

  const header = (
    <PageHeader
      title={t('activity.title')}
      description={t('activity.description')}
      actions={
        week.data ? (
          <Button variant="secondary" size="sm" leftIcon={<Target aria-hidden className="size-4" />} onClick={() => setGoalsOpen(true)}>
            {t('activity.goals.button')}
          </Button>
        ) : undefined
      }
    />
  );

  if (week.isPending) {
    return (
      <>
        {header}
        <div role="status" aria-label={t('activity.loading')} className="space-y-4">
          <Skeleton className="h-72 rounded-[28px]" />
          <Skeleton className="h-56 rounded-[28px]" />
        </div>
      </>
    );
  }
  if (week.isError) {
    return (
      <>
        {header}
        {isApiError(week.error) && week.error.code === 'FORBIDDEN' ? (
          <PermissionDenied description={t('activity.forbidden')} />
        ) : (
          <ErrorState error={week.error} title={t('activity.loadError')} onRetry={() => void week.refetch()} retrying={week.isRefetching} />
        )}
      </>
    );
  }

  const { goals } = week.data;
  const series = buildSeries(week.data.days, { to: week.data.today, liveTodaySteps: live.steps });
  const today = series[series.length - 1]!;

  return (
    <div className="space-y-6">
      {header}
      <div className="space-y-6 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6 lg:space-y-0">
        <section aria-labelledby="activity-steps" className={panel}>
          <h2 id="activity-steps" className="flex items-center gap-2 text-sm font-medium">
            <Footprints aria-hidden className="size-5 text-brand" />
            {t('activity.steps.cardTitle')}
          </h2>
          <div className="mt-4 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="font-display text-5xl font-bold tabular leading-none">
                {live.steps === null ? t('activity.steps.noLiveValue') : formatNumber(live.steps)}
              </p>
              <p className="mt-1 text-sm text-muted">{t('activity.steps.today')}</p>
              {live.steps !== null && (
                <p className="mt-2 text-sm font-medium">{t('activity.steps.kmEstimate', { km: formatNumber(stepsToKm(live.steps)) })}</p>
              )}
            </div>
            {live.steps !== null && (
              <ProgressRing
                value={live.steps}
                max={goals.step_goal}
                size={104}
                thickness={10}
                label={t('activity.steps.goalRingLabel')}
                valueText={t('activity.steps.goalRingValue', { steps: formatNumber(live.steps), goal: formatNumber(goals.step_goal) })}
              >
                <span className="font-display text-xl font-bold tabular">{goalPercent(live.steps, goals.step_goal)}%</span>
              </ProgressRing>
            )}
          </div>
          {live.steps !== null && (
            <p className="mt-2 text-xs text-muted">
              {t('activity.steps.goalProgress', { percent: goalPercent(live.steps, goals.step_goal), goal: formatNumber(goals.step_goal) })}
            </p>
          )}
          <h3 className="mt-6 text-xs font-medium uppercase tracking-wide text-muted">{t('activity.steps.weekTitle')}</h3>
          <WeeklyStepBars series={series} className="mt-6" height={140} />
          <HealthPanel status={status.data} readAt={live.readAt} onManual={() => setManualOpen(true)} />
        </section>

        <WaterPanel status={status.data} todayMl={today.water_ml} goal={goals.water_goal_ml} trend={series.map((d) => ({ day: d.day, ml: d.water_ml }))} />
      </div>
      <p className="flex gap-2 text-xs text-muted">
        <Lock aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {t('activity.privacy')}
      </p>
      <ManualStepsDialog open={manualOpen} onOpenChange={setManualOpen} />
      <GoalsDialog key={goalsOpen ? 'open' : 'closed'} open={goalsOpen} onOpenChange={setGoalsOpen} goals={goals} />
    </div>
  );
}

/** Connection state for the phone's health app, with the one action that fits it. */
function HealthPanel({ status, readAt, onManual }: { status: HealthStatus | undefined; readAt: string | null; onManual: () => void }) {
  const t = useT();
  const connect = useConnectHealth();
  if (!status) return <Skeleton className="mt-5 h-20 rounded-2xl" />;
  const ios = status.platform === 'healthkit';
  const sourceName = status.platform ? t(`activity.source.${status.platform}` as const) : '';

  const doConnect = () =>
    connect.mutate(undefined, {
      onSuccess: (outcome) => {
        if (outcome === 'connected') toast.success(t('activity.connect.connectedToast'));
      },
      onError: () => toast.error(t('activity.connect.failed')),
    });

  const manualButton = (label: string) => (
    <Button variant="ghost" size="sm" leftIcon={<Pencil aria-hidden className="size-4" />} onClick={onManual}>
      {label}
    </Button>
  );

  if (status.availability === 'unsupported' || status.availability === 'unavailable') {
    const web = status.availability === 'unsupported';
    return (
      <Notice className="mt-5" title={web ? t('activity.connect.webTitle') : t('activity.connect.unavailableTitle')} action={manualButton(t('activity.manual.button'))}>
        {web ? t('activity.connect.webBody') : t('activity.connect.unavailableBody')}
      </Notice>
    );
  }
  if (status.availability === 'not_installed' || status.availability === 'update_required') {
    const update = status.availability === 'update_required';
    return (
      <Notice
        tone="warn"
        className="mt-5"
        title={update ? t('activity.connect.updateTitle') : t('activity.connect.notInstalledTitle')}
        action={
          <Button size="sm" onClick={() => openExternalUrl(health.HEALTH_CONNECT_PLAY_URL)}>
            {update ? t('activity.connect.updateHealthConnect') : t('activity.connect.getHealthConnect')}
          </Button>
        }
      >
        {update ? t('activity.connect.updateBody') : t('activity.connect.notInstalledBody')}
      </Notice>
    );
  }
  if (!status.connected) {
    return (
      <div className="mt-5 rounded-2xl bg-surface-raised p-4">
        <p className="flex items-center gap-2 font-semibold">
          <HeartPulse aria-hidden className="size-5 text-brand" />
          {ios ? t('activity.connect.titleIos') : t('activity.connect.titleAndroid')}
        </p>
        <p className="mt-1 text-sm text-muted">{t('activity.connect.body')}</p>
        {connect.data === 'denied' && <p className="mt-2 text-sm text-warn-fg">{t('activity.connect.deniedBody')}</p>}
        <Button className="mt-3" fullWidth loading={connect.isPending} onClick={doConnect}>
          {ios ? t('activity.connect.buttonIos') : t('activity.connect.buttonAndroid')}
        </Button>
      </div>
    );
  }
  if (!status.steps) {
    return (
      <Notice
        tone="warn"
        className="mt-5"
        title={t('activity.connect.deniedTitle')}
        action={
          <div className="flex flex-wrap gap-2">
            <Button size="sm" loading={connect.isPending} onClick={doConnect}>{t('activity.connect.tryAgain')}</Button>
            {!ios && (
              <Button variant="secondary" size="sm" leftIcon={<Settings2 aria-hidden className="size-4" />} onClick={() => void health.openHealthSettings().catch(() => undefined)}>
                {t('activity.connect.openSettings')}
              </Button>
            )}
          </div>
        }
      >
        {ios ? t('activity.connect.deniedIos') : t('activity.connect.deniedBody')}
      </Notice>
    );
  }
  return (
    <div className="mt-5 space-y-2 text-xs text-muted">
      <p>
        <span className="mr-2 inline-flex items-center rounded-full bg-mint/15 px-2 py-0.5 font-semibold text-positive-fg">{t('activity.connect.connected')}</span>
        {readAt ? t('activity.steps.liveFrom', { source: sourceName, time: formatTime(readAt) }) : sourceName}
      </p>
      <p>{t('activity.steps.historyNote')}</p>
      {ios && <p>{t('activity.connect.deniedIos')}</p>}
      {manualButton(t('activity.manual.correctButton'))}
    </div>
  );
}

function WaterPanel({ status, todayMl, goal, trend }: { status: HealthStatus | undefined; todayMl: number; goal: number; trend: { day: string; ml: number }[] }) {
  const t = useT();
  const add = useAddWater(status);
  const undo = useUndoWater();
  const [customOpen, setCustomOpen] = useState(false);
  const undoMl = peekWaterUndo();
  const busy = add.isPending || undo.isPending;

  const addMl = (ml: number) =>
    add.mutate(ml, {
      onSuccess: (day) => {
        if (todayMl < goal && day.water_ml >= goal) toast.success(t('activity.water.goalReached'));
        else toast.success(t('activity.water.added', { ml: formatNumber(ml) }));
      },
      onError: (error) => toast.error(userMessageForError(error)),
    });

  const summary = trend.map((d) => `${weekdayShort(d.day, t)} ${formatNumber(d.ml)}`).join(', ');
  const sourceName = status?.platform ? t(`activity.source.${status.platform}` as const) : '';
  return (
    <section aria-labelledby="activity-water" className={panel}>
      <h2 id="activity-water" className="flex items-center gap-2 text-sm font-medium">
        <Droplet aria-hidden className="size-5 fill-teal text-teal" />
        {t('activity.water.cardTitle')}
      </h2>
      <div className="mt-4 flex items-end justify-between gap-4">
        <div>
          <p className="font-display text-5xl font-bold tabular leading-none">
            {formatNumber(todayMl)} <span className="text-lg font-semibold text-muted">{t('activity.water.unit')}</span>
          </p>
          <p className="mt-1 text-sm text-muted">{t('activity.water.ofGoal', { goal: formatNumber(goal) })}</p>
        </div>
        <WaterSparkline values={trend.map((d) => d.ml)} width={120} height={48} label={t('activity.water.trendLabel', { summary })} />
      </div>
      <ProgressBar
        className="mt-4"
        tone="info"
        value={todayMl}
        max={goal}
        label={t('activity.water.progressLabel')}
        valueText={t('activity.water.progressValue', { ml: formatNumber(todayMl), goal: formatNumber(goal) })}
      />
      <div className="mt-5 grid grid-cols-2 gap-2">
        <Button variant="secondary" leftIcon={<GlassWater aria-hidden className="size-4 text-teal" />} disabled={busy} onClick={() => addMl(WATER_GLASS_ML)}>
          {t('activity.water.addGlass', { ml: formatNumber(WATER_GLASS_ML) })}
        </Button>
        <Button variant="secondary" leftIcon={<Droplet aria-hidden className="size-4 text-teal" />} disabled={busy} onClick={() => addMl(WATER_BOTTLE_ML)}>
          {t('activity.water.addBottle', { ml: formatNumber(WATER_BOTTLE_ML) })}
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => setCustomOpen(true)}>
          {t('activity.water.addCustom')}
        </Button>
        <Button
          variant="ghost"
          leftIcon={<Undo2 aria-hidden className="size-4" />}
          disabled={busy || !undoMl}
          aria-label={undoMl ? t('activity.water.undoAria', { ml: formatNumber(undoMl) }) : undefined}
          onClick={() =>
            undo.mutate(undefined, {
              onSuccess: (result) => {
                if (result) toast.success(t('activity.water.removed', { ml: formatNumber(result.ml) }));
              },
              onError: (error) => toast.error(userMessageForError(error)),
            })
          }
        >
          {t('activity.water.undo')}
        </Button>
      </div>
      {status?.connected && status.water && (
        <p className="mt-3 text-xs text-muted">
          {t('activity.water.savedToHealth', { source: sourceName })} {t('activity.water.undoNote')}
        </p>
      )}
      <CustomWaterDialog open={customOpen} onOpenChange={setCustomOpen} onAdd={(ml) => { setCustomOpen(false); addMl(ml); }} />
    </section>
  );
}

function CustomWaterDialog({ open, onOpenChange, onAdd }: { open: boolean; onOpenChange: (open: boolean) => void; onAdd: (ml: number) => void }) {
  const t = useT();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = parseWholeNumber(value, ACTIVITY_LIMITS.waterPerEntry.min, ACTIVITY_LIMITS.waterPerEntry.max);
    if (parsed.error) {
      setError(parsed.error === 'required' ? t('activity.water.errorRequired') : parsed.error === 'whole' ? t('activity.water.errorWhole') : t('activity.water.errorRange'));
      return;
    }
    setValue('');
    setError(null);
    onAdd(parsed.value!);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('activity.water.customTitle')} description={t('activity.water.customDescription')} size="sm">
      <form onSubmit={submit} noValidate className="space-y-4">
        <Input
          label={t('activity.water.customAmount')}
          inputMode="numeric"
          autoComplete="off"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          error={error ?? undefined}
          autoFocus
        />
        <Button type="submit" fullWidth>{t('activity.water.customSave')}</Button>
      </form>
    </Dialog>
  );
}

function ManualStepsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const yesterday = addDaysToDate(gymToday(), -1);
  const choices = lastDays(7, yesterday).reverse();
  const [day, setDay] = useState(yesterday);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (steps: number) => api.activity.logSteps([{ day, steps, source: 'manual' }]),
    onSuccess: () => {
      toast.success(t('activity.manual.saved'));
      void queryClient.invalidateQueries({ queryKey: activityKeys.week() });
      setValue('');
      onOpenChange(false);
    },
    onError: (err) => toast.error(userMessageForError(err)),
  });
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = parseWholeNumber(value, ACTIVITY_LIMITS.steps.min, ACTIVITY_LIMITS.steps.max);
    if (parsed.error) {
      setError(parsed.error === 'required' ? t('activity.manual.errorRequired') : parsed.error === 'whole' ? t('activity.manual.errorWhole') : t('activity.manual.errorRange'));
      return;
    }
    setError(null);
    save.mutate(parsed.value!);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('activity.manual.title')} description={t('activity.manual.description')} size="sm" dismissible={!save.isPending}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <Select
          label={t('activity.manual.day')}
          value={day}
          onChange={(e) => setDay(e.target.value)}
          options={choices.map((d) => ({ value: d, label: `${weekdayShort(d, t)}, ${formatDate(d)}` }))}
        />
        <Input
          label={t('activity.manual.steps')}
          inputMode="numeric"
          autoComplete="off"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          error={error ?? undefined}
        />
        <Button type="submit" fullWidth loading={save.isPending}>{t('activity.manual.save')}</Button>
      </form>
    </Dialog>
  );
}

function GoalsDialog({ open, onOpenChange, goals }: { open: boolean; onOpenChange: (open: boolean) => void; goals: ActivityGoals }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [steps, setSteps] = useState(String(goals.step_goal));
  const [water, setWater] = useState(String(goals.water_goal_ml));
  const [errors, setErrors] = useState<{ steps?: string; water?: string }>({});
  const save = useMutation({
    mutationFn: (next: ActivityGoals) => api.activity.setGoals(next),
    onSuccess: () => {
      toast.success(t('activity.goals.saved'));
      void queryClient.invalidateQueries({ queryKey: activityKeys.week() });
      onOpenChange(false);
    },
    onError: (err) => toast.error(userMessageForError(err)),
  });
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const s = parseWholeNumber(steps, ACTIVITY_LIMITS.stepGoal.min, ACTIVITY_LIMITS.stepGoal.max);
    const w = parseWholeNumber(water, ACTIVITY_LIMITS.waterGoal.min, ACTIVITY_LIMITS.waterGoal.max);
    const next = {
      steps: s.error ? (s.error === 'whole' ? t('activity.goals.errorWhole') : t('activity.goals.errorStepRange')) : undefined,
      water: w.error ? (w.error === 'whole' ? t('activity.goals.errorWhole') : t('activity.goals.errorWaterRange')) : undefined,
    };
    setErrors(next);
    if (next.steps || next.water) return;
    save.mutate({ step_goal: s.value!, water_goal_ml: w.value! });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('activity.goals.title')}
      description={t('activity.goals.description')}
      size="sm"
      dismissible={!save.isPending}
    >
      <form onSubmit={submit} noValidate className="space-y-4">
        <Input label={t('activity.goals.steps')} inputMode="numeric" value={steps} onChange={(e) => setSteps(e.target.value)} error={errors.steps} />
        <Input label={t('activity.goals.water')} inputMode="numeric" value={water} onChange={(e) => setWater(e.target.value)} error={errors.water} />
        <Button type="submit" fullWidth loading={save.isPending}>{t('activity.goals.save')}</Button>
      </form>
    </Dialog>
  );
}
