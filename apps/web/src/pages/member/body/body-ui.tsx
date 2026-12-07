import type React from 'react';
import { useEffect, useId, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ChevronDown, Info, Pencil, Ruler, Scale, Trash2 } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDate, gymToday } from '@/lib/dates';
import { T, translate, useT, type TFunction } from '@/lib/i18n';
import {
  BMI_CATEGORY_TONE,
  DEFAULT_BMI_STANDARD,
  bmiCategory,
  bmiCategoryRanges,
  bmiScalePosition,
  calculateBmi,
  healthyWeightRange,
  validateBodyForm,
  type BmiCategory,
  type BmiStandard,
  type BodyFormErrors,
  type BodyFormValues,
} from '@/lib/bmi';
import { Button, Chip, ConfirmDialog, DateInput, Input, Notice, Textarea, cn, toast } from '@/components/ui';
import type { BodyMeasurement } from '@/types/body';

/** Query keys. `memberId` undefined = the signed-in member's own record. */
export const bodyKeys = {
  list: (memberId?: string) => ['body', memberId ?? 'me'] as const,
  latest: (memberId?: string) => ['body-latest', memberId ?? 'me'] as const,
};

/** BMI category name in the current language (lib/bmi keeps the English labels). */
export function bmiCategoryLabel(category: BmiCategory, t: TFunction = translate): string {
  return t(`member.body.category.${category}` as const);
}

/** Cut-off range text from lib/bmi ("below 18.5", "23–24.9", "25 and above") in the current language. */
function rangeLabel(range: string, t: TFunction): string {
  if (range.startsWith('below ')) return t('member.body.rangeBelow', { value: range.slice(6) });
  if (range.endsWith(' and above')) return t('member.body.rangeAbove', { value: range.slice(0, -10) });
  return range;
}

export function formatKg(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : `${Number(value).toFixed(1).replace(/\.0$/, '')} kg`;
}

export function formatCm(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : `${Number(value).toFixed(1).replace(/\.0$/, '')} cm`;
}

/* ------------------------------------------------------------------ */
/* Category chip, gauge and legend                                     */
/* ------------------------------------------------------------------ */

export function BmiCategoryChip({ bmi, standard = DEFAULT_BMI_STANDARD }: { bmi: number; standard?: BmiStandard }) {
  const category = bmiCategory(bmi, standard);
  const t = useT();
  return <Chip tone={BMI_CATEGORY_TONE[category]}>{bmiCategoryLabel(category, t)}</Chip>;
}

/** Horizontal BMI scale (15–35) with the Asian-Indian bands and a marker for the value. */
export function BmiGauge({ bmi, standard = DEFAULT_BMI_STANDARD }: { bmi: number; standard?: BmiStandard }) {
  const cut: [number, number, number] = standard === 'asian' ? [18.5, 23, 25] : [18.5, 25, 30];
  const pos = (n: number) => bmiScalePosition(n);
  const bands = [
    { from: 0, to: pos(cut[0]), className: 'bg-teal/60' },
    { from: pos(cut[0]), to: pos(cut[1]), className: 'bg-mint' },
    { from: pos(cut[1]), to: pos(cut[2]), className: 'bg-warn' },
    { from: pos(cut[2]), to: 100, className: 'bg-danger' },
  ];
  return (
    <div aria-hidden className="relative pt-3">
      <div className="flex h-2.5 overflow-hidden rounded-full">
        {bands.map((b) => <span key={b.from} className={b.className} style={{ width: `${b.to - b.from}%` }} />)}
      </div>
      <span
        className="absolute top-0 size-0 -translate-x-1/2 border-x-[7px] border-t-[9px] border-x-transparent border-t-fg"
        style={{ left: `${pos(bmi)}%` }}
      />
      <div className="mt-1 flex justify-between text-[11px] text-muted tabular">
        <span>15</span>
        <span>{cut[0]}</span>
        <span>{cut[1]}</span>
        <span>{cut[2]}</span>
        <span>35</span>
      </div>
    </div>
  );
}

/** Explains the cut-offs used (Asian-Indian by default) and shows WHO alongside. */
export function BmiCutoffsNote({ className }: { className?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <section aria-labelledby="bmi-cutoffs" className={cn('rounded-[24px] border border-white/5 bg-surface p-4 text-sm', className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls="bmi-cutoffs-body"
        onClick={() => setOpen((v) => !v)}
        className="focus-ring flex w-full items-center gap-3 rounded-xl text-left"
      >
        <Info aria-hidden className="size-5 shrink-0 text-info-fg" />
        <span className="min-w-0 flex-1">
          <span id="bmi-cutoffs" className="block font-semibold">{t('member.body.cutoffsTitle')}</span>
          <span className="block text-xs text-muted">{t('member.body.cutoffsHint')}</span>
        </span>
        <ChevronDown aria-hidden className={cn('size-4 shrink-0 text-subtle transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div id="bmi-cutoffs-body" className="mt-3 grid gap-3 sm:grid-cols-2">
          {(['asian', 'who'] as const).map((standard) => (
            <table key={standard} className="w-full text-left text-xs">
              <caption className="mb-1 text-left text-xs font-semibold text-fg">
                {standard === 'asian' ? t('member.body.standardAsian') : t('member.body.standardWho')}{standard === DEFAULT_BMI_STANDARD ? t('member.body.usedHere') : ''}
              </caption>
              <tbody>
                {bmiCategoryRanges(standard).map((r) => (
                  <tr key={r.category} className="border-t border-line">
                    <th scope="row" className="py-1 pr-2 font-medium">{bmiCategoryLabel(r.category, t)}</th>
                    <td className="py-1 text-muted tabular">{rangeLabel(r.range, t)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Latest summary                                                      */
/* ------------------------------------------------------------------ */

/** Ring colour per BMI band (reference design: yellow ring; the healthy band in mint). */
const BMI_RING_COLOUR: Record<BmiCategory, string> = { underweight: '#29B8C8', normal: '#ABD4BF', overweight: '#F9C541', obese: '#E4634C' };

/** Decorative ring for the BMI value: the arc fills to the value's place on the 15–35 scale. */
function BmiRing({ bmi, category, children }: { bmi: number; category: BmiCategory; children: React.ReactNode }) {
  const size = 200;
  const thickness = 18;
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.min(100, Math.max(2, bmiScalePosition(bmi)));
  return (
    <div className="relative mx-auto size-[200px] max-w-full">
      <svg viewBox={`0 0 ${size} ${size}`} className="size-full -rotate-90" aria-hidden focusable="false">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={thickness} className="stroke-surface-raised" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={BMI_RING_COLOUR[category]}
          strokeWidth={thickness}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c - (p / 100) * c}
          style={{ transition: 'stroke-dashoffset 0.6s cubic-bezier(0.22,1,0.36,1)' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{children}</div>
    </div>
  );
}

export function BmiSummary({ latest, previous, variant = 'default' }: { latest: BodyMeasurement; previous?: BodyMeasurement | null; variant?: 'default' | 'member' }) {
  const t = useT();
  const category = bmiCategory(latest.bmi);
  const range = healthyWeightRange(latest.height_cm);
  const change = previous ? Math.round((latest.weight_kg - previous.weight_kg) * 10) / 10 : null;
  const changeText = change === null ? null : change === 0 ? t('member.body.noChange') : t('member.body.sinceLast', { change: `${change > 0 ? '+' : '−'}${Math.abs(change)}` });
  if (variant === 'member') {
    // Member app (reference design): big ring with the value in the middle, then dark stat cards.
    return (
      <section aria-labelledby="bmi-latest" className="space-y-3">
        <div className="rounded-card border border-white/[0.07] bg-surface p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 id="bmi-latest" className="flex items-center gap-2 text-sm font-medium text-fg">
              <Scale aria-hidden className="size-[1.125rem] text-brand" />
              {t('member.body.yourBmi')}
            </h2>
            <span className="text-xs text-muted"><T k="member.body.onDate" values={{ date: <span className="tabular">{formatDate(latest.measured_on)}</span> }} /></span>
          </div>
          <div className="py-5">
            <BmiRing bmi={latest.bmi} category={category}>
              <span className="font-display text-5xl font-semibold leading-none tracking-tight tabular">{latest.bmi.toFixed(1)}</span>
              <span className="mt-3"><BmiCategoryChip bmi={latest.bmi} /></span>
            </BmiRing>
          </div>
          <BmiGauge bmi={latest.bmi} />
          <p className="sr-only">{t('member.body.srSummary', { bmi: latest.bmi.toFixed(1), category: bmiCategoryLabel(category, t) })}</p>
        </div>
        <dl className="grid grid-cols-2 gap-3">
          <div className="min-w-0 rounded-card border border-white/[0.07] bg-surface p-4">
            <dt className="flex items-center gap-2 text-sm font-medium text-fg"><Scale aria-hidden className="size-4 text-brand" />{t('member.body.weight')}</dt>
            <dd className="mt-3 font-display text-[1.6rem] font-semibold leading-none tabular">{formatKg(latest.weight_kg)}</dd>
            {changeText && <dd className="mt-1.5 text-xs text-muted tabular">{changeText}</dd>}
          </div>
          <div className="min-w-0 rounded-card border border-white/[0.07] bg-surface p-4">
            <dt className="flex items-center gap-2 text-sm font-medium text-fg"><Ruler aria-hidden className="size-4 text-teal" />{t('member.body.height')}</dt>
            <dd className="mt-3 font-display text-[1.6rem] font-semibold leading-none tabular">{formatCm(latest.height_cm)}</dd>
          </div>
        </dl>
        {range && (
          <p className="rounded-card border border-white/[0.07] bg-surface px-4 py-3 text-sm">
            <T k="member.body.healthyFor" values={{ height: <span className="tabular">{formatCm(latest.height_cm)}</span>, range: <span className="font-semibold tabular">{range.min}–{range.max} kg</span> }} />
            <span className="block text-xs text-muted">{t('member.body.healthyBmi')}</span>
          </p>
        )}
        {(latest.waist_cm !== null || latest.body_fat_pct !== null) && (
          <p className="px-1 text-xs text-muted">
            {latest.waist_cm !== null && <T k="member.body.waistValue" values={{ value: <span className="tabular">{formatCm(latest.waist_cm)}</span> }} />}
            {latest.waist_cm !== null && latest.body_fat_pct !== null && ' · '}
            {latest.body_fat_pct !== null && <T k="member.body.bodyFatValue" values={{ value: <span className="tabular">{latest.body_fat_pct}%</span> }} />}
          </p>
        )}
      </section>
    );
  }
  return (
    <section aria-labelledby="bmi-latest" className="rounded-[28px] border border-white/5 bg-surface p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="bmi-latest" className="text-sm font-semibold text-muted">{t('member.body.yourBmi')}</h2>
          <p className="mt-1 font-display text-[2.75rem] font-bold leading-none tracking-tight tabular">{latest.bmi.toFixed(1)}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <BmiCategoryChip bmi={latest.bmi} />
            <span className="text-xs text-muted"><T k="member.body.onDate" values={{ date: <span className="tabular">{formatDate(latest.measured_on)}</span> }} /></span>
          </div>
        </div>
        <dl className="grid shrink-0 gap-1 text-right text-sm">
          <div><dt className="sr-only">{t('member.body.weight')}</dt><dd className="font-display text-lg font-semibold tabular">{formatKg(latest.weight_kg)}</dd></div>
          <div><dt className="sr-only">{t('member.body.height')}</dt><dd className="text-muted tabular">{formatCm(latest.height_cm)}</dd></div>
          {change !== null && (
            <div>
              <dt className="sr-only">{t('member.body.changeSince')}</dt>
              <dd className="text-xs text-muted tabular">{change === 0 ? t('member.body.noChange') : t('member.body.sinceLast', { change: `${change > 0 ? '+' : '−'}${Math.abs(change)}` })}</dd>
            </div>
          )}
        </dl>
      </div>
      <div className="mt-4">
        <BmiGauge bmi={latest.bmi} />
        <p className="sr-only">{t('member.body.srSummary', { bmi: latest.bmi.toFixed(1), category: bmiCategoryLabel(category, t) })}</p>
      </div>
      {range && (
        <p className="mt-3 rounded-2xl bg-surface-sunken px-3 py-2 text-sm">
          <T k="member.body.healthyFor" values={{ height: <span className="tabular">{formatCm(latest.height_cm)}</span>, range: <span className="font-semibold tabular">{range.min}–{range.max} kg</span> }} />
          <span className="block text-xs text-muted">{t('member.body.healthyBmi')}</span>
        </p>
      )}
      {(latest.waist_cm !== null || latest.body_fat_pct !== null) && (
        <p className="mt-2 text-xs text-muted">
          {latest.waist_cm !== null && <T k="member.body.waistValue" values={{ value: <span className="tabular">{formatCm(latest.waist_cm)}</span> }} />}
          {latest.waist_cm !== null && latest.body_fat_pct !== null && ' · '}
          {latest.body_fat_pct !== null && <T k="member.body.bodyFatValue" values={{ value: <span className="tabular">{latest.body_fat_pct}%</span> }} />}
        </p>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Trend chart                                                         */
/* ------------------------------------------------------------------ */

export function BodyTrendChart({ entries }: { entries: BodyMeasurement[] }) {
  const t = useT();
  const fillId = `body-trend-fill-${useId().replace(/:/g, '')}`;
  const data = useMemo(
    () => [...entries].sort((a, b) => a.measured_on.localeCompare(b.measured_on)).slice(-60)
      .map((e) => ({ date: e.measured_on, label: formatDate(e.measured_on, 'dd MMM'), weight: e.weight_kg, bmi: e.bmi })),
    [entries],
  );
  if (data.length < 2) return null;
  const weights = data.map((d) => d.weight);
  const min = Math.floor(Math.min(...weights) - 2);
  const max = Math.ceil(Math.max(...weights) + 2);
  return (
    <section aria-labelledby="body-trend" className="rounded-card border border-white/[0.07] bg-surface p-5">
      <h2 id="body-trend" className="font-display text-lg font-semibold">{t('member.body.trend')}</h2>
      <p className="text-xs text-muted">{t('member.body.lastEntries', { count: data.length })}</p>
      <div className="mt-3 h-44 text-muted">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#F9C541" stopOpacity={0.35} />
                <stop offset="100%" stopColor="#F9C541" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="currentColor" strokeOpacity={0.18} />
            <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} stroke="currentColor" minTickGap={16} />
            <YAxis domain={[min, max]} tickLine={false} axisLine={false} fontSize={11} width={36} stroke="currentColor" allowDecimals={false} />
            <Tooltip
              formatter={(value, name) => (name === 'weight' ? [`${value} kg`, t('member.body.weight')] : [String(value), String(name)])}
              labelFormatter={(_label, payload) => {
                const row = payload?.[0]?.payload as { date?: string; bmi?: number } | undefined;
                return row?.date ? `${formatDate(row.date)} · BMI ${row.bmi}` : '';
              }}
              cursor={{ stroke: 'currentColor', strokeOpacity: 0.3 }}
              contentStyle={{ borderRadius: 14, fontSize: 12, background: 'rgb(var(--c-surface-raised))', border: '1px solid rgb(var(--c-line))', color: 'rgb(var(--c-fg))' }}
              labelStyle={{ color: 'rgb(var(--c-fg))' }}
              itemStyle={{ color: 'rgb(var(--c-fg))' }}
            />
            <Area type="monotone" dataKey="weight" stroke="#F9C541" strokeWidth={2.5} fill={`url(#${fillId})`} dot={{ r: 3, fill: '#F9C541', strokeWidth: 0 }} activeDot={{ r: 5 }} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <table className="sr-only">
        <caption>{t('member.body.tableCaption')}</caption>
        <thead><tr><th>{t('member.body.date')}</th><th>{t('member.body.weightKg')}</th><th>BMI</th></tr></thead>
        <tbody>{data.map((d) => <tr key={d.date}><td>{formatDate(d.date)}</td><td>{d.weight}</td><td>{d.bmi}</td></tr>)}</tbody>
      </table>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Entry form                                                          */
/* ------------------------------------------------------------------ */

function emptyValues(today: string, editing?: BodyMeasurement | null): BodyFormValues {
  return {
    measured_on: editing?.measured_on ?? today,
    height_cm: editing ? String(editing.height_cm) : '',
    weight_kg: editing ? String(editing.weight_kg) : '',
    waist_cm: editing?.waist_cm != null ? String(editing.waist_cm) : '',
    body_fat_pct: editing?.body_fat_pct != null ? String(editing.body_fat_pct) : '',
    notes: editing?.notes ?? '',
  };
}

/**
 * Add / edit form. `memberId` undefined = the signed-in member. Height is remembered: when a previous entry
 * exists the field is optional and pre-filled hint shows the last height.
 */
export function BodyEntryForm({
  memberId,
  lastHeight,
  editing,
  onDone,
  subject = 'self',
}: {
  memberId?: string;
  lastHeight: number | null;
  editing?: BodyMeasurement | null;
  onDone?: () => void;
  subject?: 'self' | 'member';
}) {
  const t = useT();
  const qc = useQueryClient();
  const today = gymToday();
  const [values, setValues] = useState<BodyFormValues>(() => emptyValues(today, editing));
  const [errors, setErrors] = useState<BodyFormErrors>({});
  const [showMore, setShowMore] = useState(Boolean(editing && (editing.waist_cm !== null || editing.body_fat_pct !== null || editing.notes)));
  const [changeHeight, setChangeHeight] = useState(Boolean(editing) || !lastHeight);
  const editingId = editing?.id;
  useEffect(() => {
    setValues(emptyValues(today, editing));
    setErrors({});
    setChangeHeight(Boolean(editing) || !lastHeight);
    // Reset only when switching between add and a different entry.
  }, [editingId]);

  const set = (key: keyof BodyFormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const next = { ...values, [key]: e.target.value };
    setValues(next);
    if (errors[key]) setErrors({ ...errors, [key]: undefined });
  };

  const heightForPreview = values.height_cm.trim() ? Number(values.height_cm.replace(',', '.')) : lastHeight;
  const preview = calculateBmi(Number(values.weight_kg.replace(',', '.')) || null, heightForPreview || null);

  const save = useMutation({
    mutationFn: async () => {
      // Editing keeps the entry's own height (pre-filled); a new entry may leave height blank to reuse the last one.
      const result = validateBodyForm(values, today, editing ? null : lastHeight);
      if (!result.ok) {
        setErrors(result.errors);
        throw Object.assign(new Error('invalid'), { invalid: true });
      }
      const v = result.value;
      return api.body.save(memberId, {
        id: editing?.id,
        measured_on: v.measured_on,
        height_cm: v.height_cm,
        weight_kg: v.weight_kg,
        waist_cm: v.waist_cm,
        body_fat_pct: v.body_fat_pct,
        notes: v.notes,
      });
    },
    meta: { silentError: true },
    onSuccess: (saved) => {
      toast.success(editing ? t('member.body.entryUpdated') : t('member.body.saved'), { description: `BMI ${saved.bmi.toFixed(1)} · ${bmiCategoryLabel(bmiCategory(saved.bmi), t)}` });
      void qc.invalidateQueries({ queryKey: bodyKeys.list(memberId) });
      void qc.invalidateQueries({ queryKey: bodyKeys.latest(memberId) });
      if (!editing) setValues({ ...emptyValues(today), height_cm: '' });
      setChangeHeight(false);
      onDone?.();
    },
  });
  const serverError = save.isError && !(save.error as { invalid?: boolean }).invalid ? save.error : null;

  return (
    <form
      noValidate
      aria-label={editing ? t('member.body.editEntry') : t('member.body.addEntry')}
      onSubmit={(e) => {
        e.preventDefault();
        if (!save.isPending) save.mutate();
      }}
      className="space-y-4"
    >
      <div className="grid grid-cols-2 gap-3">
        <Input
          label={t('member.body.weight')}
          required
          inputMode="decimal"
          autoComplete="off"
          placeholder="e.g. 68.5"
          rightAdornment={<span className="text-sm">kg</span>}
          value={values.weight_kg}
          onChange={set('weight_kg')}
          error={errors.weight_kg}
        />
        {changeHeight ? (
          <Input
            label={t('member.body.height')}
            required={!lastHeight}
            optional={Boolean(lastHeight)}
            inputMode="decimal"
            autoComplete="off"
            placeholder={lastHeight ? String(lastHeight) : 'e.g. 170'}
            rightAdornment={<span className="text-sm">cm</span>}
            value={values.height_cm}
            onChange={set('height_cm')}
            error={errors.height_cm}
            hint={lastHeight && !editing ? t('member.body.leaveBlank', { height: formatCm(lastHeight) }) : undefined}
          />
        ) : (
          <div className="min-w-0">
            <p className="mb-1.5 text-sm font-medium">{t('member.body.height')}</p>
            <div className="flex min-h-11 items-center justify-between gap-2 rounded-xl bg-surface-sunken px-3">
              <span className="tabular">{formatCm(lastHeight)}</span>
              <button type="button" className="focus-ring rounded-lg text-sm font-semibold text-info-fg" onClick={() => setChangeHeight(true)}>
                {t('member.body.change')}
              </button>
            </div>
            <p className="mt-1.5 text-xs text-muted">{subject === 'self' ? t('member.body.fromYourLast') : t('member.body.fromTheLast')}</p>
          </div>
        )}
      </div>
      <DateInput label={t('member.body.date')} required max={today} value={values.measured_on} onChange={set('measured_on')} error={errors.measured_on} />

      {preview !== null && preview >= 10 && preview <= 70 && (
        <p aria-live="polite" className="flex flex-wrap items-center gap-2 rounded-2xl bg-surface-sunken px-3 py-2 text-sm">
          BMI <span className="font-display text-lg font-semibold tabular">{preview.toFixed(1)}</span>
          <BmiCategoryChip bmi={preview} />
        </p>
      )}

      {showMore ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input label={t('member.body.waist')} optional inputMode="decimal" autoComplete="off" rightAdornment={<span className="text-sm">cm</span>}
              value={values.waist_cm} onChange={set('waist_cm')} error={errors.waist_cm} />
            <Input label={t('member.body.bodyFat')} optional inputMode="decimal" autoComplete="off" rightAdornment={<span className="text-sm">%</span>}
              value={values.body_fat_pct} onChange={set('body_fat_pct')} error={errors.body_fat_pct} />
          </div>
          <Textarea label={t('member.body.note')} optional rows={2} maxLength={300} value={values.notes} onChange={set('notes')} error={errors.notes}
            hint={t('member.body.noteHint')} />
        </div>
      ) : (
        <button type="button" className="focus-ring rounded-lg text-sm font-semibold text-info-fg" onClick={() => setShowMore(true)}>
          {t('member.body.addMore')}
        </button>
      )}

      {serverError && <Notice tone="danger" title={t('member.health.notSaved')}>{userMessageForError(serverError)}</Notice>}
      <div className="flex gap-2">
        {editing && onDone && <Button variant="secondary" onClick={onDone}>{t('common.cancel')}</Button>}
        <Button type="submit" size="lg" fullWidth loading={save.isPending} loadingText={t('common.saving')}>
          {editing ? t('member.body.saveChanges') : t('member.body.saveEntry')}
        </Button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ */
/* History                                                             */
/* ------------------------------------------------------------------ */

export function BodyHistory({
  entries,
  memberId,
  onEdit,
  showRecorder = false,
}: {
  entries: BodyMeasurement[];
  memberId?: string;
  onEdit?: (entry: BodyMeasurement) => void;
  showRecorder?: boolean;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [deleting, setDeleting] = useState<BodyMeasurement | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api.body.remove(id),
    onSuccess: () => {
      toast.success(t('member.body.entryDeleted'));
      void qc.invalidateQueries({ queryKey: bodyKeys.list(memberId) });
      void qc.invalidateQueries({ queryKey: bodyKeys.latest(memberId) });
    },
  });
  return (
    <>
      <ul aria-label={t('member.body.historyLabel')} className="divide-y divide-line overflow-hidden rounded-[28px] border border-white/5 bg-surface">
        {entries.map((e, i) => {
          const prev = entries[i + 1];
          const delta = prev ? Math.round((e.weight_kg - prev.weight_kg) * 10) / 10 : null;
          return (
            <li key={e.id} className="flex items-center gap-3 px-4 py-3">
              <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-raised text-muted"><Scale className="size-5" /></span>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px] font-semibold">
                  <span className="tabular">{formatKg(e.weight_kg)}</span>
                  <span className="text-sm font-normal text-muted">BMI <span className="tabular">{e.bmi.toFixed(1)}</span></span>
                  <BmiCategoryChip bmi={e.bmi} />
                </p>
                <p className="text-xs text-muted">
                  <span className="tabular">{formatDate(e.measured_on)}</span>
                  {' · '}<Ruler aria-hidden className="inline size-3" /> <span className="tabular">{formatCm(e.height_cm)}</span>
                  {delta !== null && delta !== 0 && <> · <span className="tabular">{delta > 0 ? '+' : '−'}{Math.abs(delta)} kg</span></>}
                  {e.waist_cm !== null && <> · <T k="member.body.waistShort" values={{ value: <span className="tabular">{formatCm(e.waist_cm)}</span> }} /></>}
                  {e.body_fat_pct !== null && <> · <T k="member.body.fatShort" values={{ value: <span className="tabular">{e.body_fat_pct}%</span> }} /></>}
                  {showRecorder && e.recorded_role && e.recorded_role !== 'member' && <> · {t('member.body.byName', { name: e.recorded_by_name ?? t('member.body.staff') })}</>}
                </p>
                {e.notes && <p className="mt-0.5 truncate text-xs text-subtle">{e.notes}</p>}
              </div>
              {onEdit && (
                <button type="button" aria-label={t('member.body.editFor', { date: formatDate(e.measured_on) })} onClick={() => onEdit(e)}
                  className="focus-ring flex size-10 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface-raised">
                  <Pencil aria-hidden className="size-4" />
                </button>
              )}
              <button type="button" aria-label={t('member.body.deleteFor', { date: formatDate(e.measured_on) })} onClick={() => setDeleting(e)}
                className="focus-ring flex size-10 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface-raised">
                <Trash2 aria-hidden className="size-4" />
              </button>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(o) => { if (!o) setDeleting(null); }}
        title={t('member.body.deleteTitle')}
        description={deleting ? t('member.body.deleteBody', { weight: formatKg(deleting.weight_kg), date: formatDate(deleting.measured_on) }) : undefined}
        confirmLabel={t('member.body.delete')}
        requireReason={false}
        destructive
        onConfirm={async () => {
          if (deleting) await remove.mutateAsync(deleting.id);
          setDeleting(null);
        }}
      />
    </>
  );
}

export function BmiDisclaimer({ className }: { className?: string }) {
  const t = useT();
  return <p className={cn('text-xs text-muted', className)}>{t('member.body.disclaimer')}</p>;
}
