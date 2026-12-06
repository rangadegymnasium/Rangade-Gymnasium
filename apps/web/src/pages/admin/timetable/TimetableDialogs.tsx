import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useAuth } from '@/app/auth-context';
import { userMessageForError } from '@/lib/api/errors';
import {
  DAY_LABELS,
  MAX_EXERCISES,
  MAX_URL_LENGTH,
  WEEK_ORDER,
  cleanExercises,
  timeRange,
  timetableInputProblem,
} from '@/lib/timetable';
import {
  Button,
  ConfirmDialog,
  DateInput,
  Dialog,
  FormGrid,
  IconButton,
  Input,
  Notice,
  Select,
  Switch,
  Textarea,
  fullRow,
  notify,
} from '@/components/ui';
import type { TimetableEntry, TimetableExercise, TimetableFilters, TimetableInput } from '@/types/timetable';
import { subscribeLanguage, translate, useT } from '@/lib/i18n';

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
/** Weekday name (0 = Sunday) in the current language. */
export function dayName(day: number): string {
  const key = DAY_KEYS[day];
  return key ? translate(`adminOps.days.${key}`) : DAY_LABELS[day] ?? String(day);
}

export const timetableKeys = {
  all: ['timetable'] as const,
  list: (filters: TimetableFilters) => ['timetable', filters] as const,
};

export function useTimetable(filters: TimetableFilters = {}) {
  return useQuery({ queryKey: timetableKeys.list(filters), queryFn: () => api.timetable.list(filters) });
}

function useInvalidateTimetable() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: timetableKeys.all });
}

/** Day choices, Monday first (labels in the current language). */
export const dayOptions = () => WEEK_ORDER.map((d) => ({ value: String(d), label: dayName(d) }));

type ExerciseRow = { key: string; name: string; sets: string; reps: string; notes: string; url: string };

let rowSeq = 0;
const newRow = (x?: Partial<TimetableExercise>): ExerciseRow => ({
  key: `x${(rowSeq += 1)}`,
  name: x?.name ?? '',
  sets: x?.sets ? String(x.sets) : '',
  reps: x?.reps ?? '',
  notes: x?.notes ?? '',
  url: x?.url ?? '',
});

/** Trainer choices: admins pick from the staff list; staff can name themselves (the staff list is admin-only). */
function useTrainerOptions(entry: TimetableEntry | null) {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const staff = useQuery({ queryKey: ['staff'], queryFn: () => api.staff.list(), enabled: isAdmin, staleTime: 5 * 60_000 });
  const options: Array<{ value: string; label: string }> = [{ value: '', label: translate('adminOps.timetable.noTrainer') }];
  if (isAdmin) {
    for (const s of staff.data ?? []) if (s.employment_status === 'active') options.push({ value: s.id, label: `${s.full_name} · ${s.designation}` });
  } else if (user?.staff_id) {
    options.push({ value: user.staff_id, label: translate('adminOps.timetable.me', { name: user.display_name }) });
  }
  if (entry?.trainer_id && !options.some((o) => o.value === entry.trainer_id)) {
    options.push({ value: entry.trainer_id, label: entry.trainer_name ?? translate('adminOps.timetable.currentTrainer') });
  }
  return options;
}

export interface TimetableEntryDialogProps {
  /** Entry to edit; null = new entry. */
  entry: TimetableEntry | null;
  /** Prefill for a new entry (e.g. the day being viewed). */
  defaults?: Partial<Pick<TimetableInput, 'day_of_week'>>;
  onClose: () => void;
}

/** Create / edit a timetable entry and its exercises (with optional reference links). */
export function TimetableEntryDialog({ entry, defaults, onClose }: TimetableEntryDialogProps) {
  const t = useT();
  const formId = useId();
  const invalidate = useInvalidateTimetable();
  const trainerOptions = useTrainerOptions(entry);
  const [title, setTitle] = useState(entry?.title ?? '');
  const [focus, setFocus] = useState(entry?.focus ?? '');
  const [referenceUrl, setReferenceUrl] = useState(entry?.reference_url ?? '');
  const [day, setDay] = useState(String(entry?.day_of_week ?? defaults?.day_of_week ?? 1));
  const [start, setStart] = useState(entry?.start_time ?? '07:00');
  const [end, setEnd] = useState(entry?.end_time ?? '08:00');
  const [trainerId, setTrainerId] = useState(entry?.trainer_id ?? '');
  const [rows, setRows] = useState<ExerciseRow[]>(() => (entry?.exercises.length ? entry.exercises.map(newRow) : [newRow()]));
  const [notes, setNotes] = useState(entry?.notes ?? '');
  const [active, setActive] = useState(entry?.is_active ?? true);
  const [sortOrder, setSortOrder] = useState(String(entry?.sort_order ?? 0));
  const [problem, setProblem] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (input: TimetableInput) => api.timetable.save(input),
    meta: { silentError: true },
    onSuccess: (saved) => {
      invalidate();
      notify.success(entry ? t('adminOps.timetable.entrySaved') : t('adminOps.timetable.entryAdded'), `${dayName(saved.day_of_week)} · ${timeRange(saved)}`);
      onClose();
    },
    onError: (error) => setProblem(userMessageForError(error)),
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const sets = rows.map((r) => (r.sets.trim() === '' ? null : Number(r.sets)));
    const input: TimetableInput = {
      ...(entry ? { id: entry.id } : {}),
      day_of_week: Number(day),
      start_time: start,
      end_time: end,
      title: title.trim(),
      focus: focus.trim() || null,
      reference_url: referenceUrl.trim() || null,
      exercises: cleanExercises(rows.map((r, i) => ({ name: r.name, sets: sets[i] ?? null, reps: r.reps, notes: r.notes, url: r.url }))),
      trainer_id: trainerId || null,
      is_active: active,
      sort_order: sortOrder.trim() === '' ? 0 : Number(sortOrder),
      notes: notes.trim() || null,
    };
    if (sets.some((s) => s !== null && !Number.isInteger(s))) {
      setProblem(t('adminOps.timetable.setsWhole'));
      return;
    }
    const message = timetableInputProblem(input);
    setProblem(message);
    if (!message) save.mutate(input);
  };

  const updateRow = (key: string, patch: Partial<ExerciseRow>) => setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={entry ? t('adminOps.timetable.editEntry') : t('adminOps.timetable.addEntry')}
      description={t('adminOps.timetable.entryDescription')}
      size="lg"
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form={formId} loading={save.isPending}>{entry ? t('adminOps.saveChanges') : t('adminOps.addEntry')}</Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-4 pb-2">
        {problem && <Notice tone="danger">{problem}</Notice>}
        <FormGrid>
          <Input label={t('adminOps.timetable.titleLabel')} required value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder={t('adminOps.timetable.titlePlaceholder')} containerClassName={fullRow} />
          <Input label={t('adminOps.timetable.focus')} optional value={focus} onChange={(e) => setFocus(e.target.value)} maxLength={80} placeholder={t('adminOps.timetable.focusPlaceholder')} />
          <Select label={t('adminOps.timetable.day')} required value={day} onChange={(e) => setDay(e.target.value)} options={dayOptions()} />
          <Select label={t('adminOps.timetable.trainer')} optional value={trainerId} onChange={(e) => setTrainerId(e.target.value)} options={trainerOptions} />
          <DateInput type="time" label={t('adminOps.timetable.starts')} required value={start} onChange={(e) => setStart(e.target.value)} />
          <DateInput type="time" label={t('adminOps.timetable.ends')} required value={end} onChange={(e) => setEnd(e.target.value)} />
          <Input label={t('adminOps.timetable.referenceLink')} optional type="url" inputMode="url" value={referenceUrl} onChange={(e) => setReferenceUrl(e.target.value)}
            maxLength={MAX_URL_LENGTH} placeholder="https://www.youtube.com/watch?v=…" hint={t('adminOps.timetable.referenceHint')} containerClassName={fullRow} />
        </FormGrid>

        <fieldset className="min-w-0 space-y-2">
          <legend className="mb-1 text-sm font-medium text-fg">{t('adminOps.timetable.exercises')} <span className="font-normal text-muted">{t('adminOps.timetable.optional')}</span></legend>
          {rows.map((r, i) => (
            <div key={r.key} className="grid grid-cols-[1fr_auto] gap-2 rounded-2xl border border-line p-3 sm:grid-cols-[2fr_4.5rem_6rem_2fr_auto] sm:items-end sm:border-0 sm:p-0">
              <Input label={t('adminOps.timetable.exerciseN', { n: i + 1 })} value={r.name} onChange={(e) => updateRow(r.key, { name: e.target.value })} maxLength={80} placeholder={t('adminOps.timetable.exercisePlaceholder')} containerClassName="col-span-1" />
              <IconButton
                label={t('adminOps.timetable.removeExercise', { n: i + 1 })}
                icon={<Trash2 aria-hidden className="size-4" />}
                onClick={() => setRows((list) => (list.length === 1 ? [newRow()] : list.filter((x) => x.key !== r.key)))}
                className="self-end sm:order-last"
              />
              <div className="col-span-2 grid grid-cols-[4.5rem_1fr] gap-2 sm:contents">
                <Input label={t('adminOps.timetable.sets')} inputMode="numeric" value={r.sets} onChange={(e) => updateRow(r.key, { sets: e.target.value.replace(/[^\d]/g, '') })} maxLength={2} />
                <Input label={t('adminOps.timetable.reps')} value={r.reps} onChange={(e) => updateRow(r.key, { reps: e.target.value })} maxLength={40} placeholder={t('adminOps.timetable.repsPlaceholder')} />
              </div>
              <Input label={t('adminOps.timetable.notes')} value={r.notes} onChange={(e) => updateRow(r.key, { notes: e.target.value })} maxLength={200} containerClassName="col-span-2 sm:col-span-1" />
              <Input label={t('adminOps.timetable.videoLink')} type="url" inputMode="url" value={r.url} onChange={(e) => updateRow(r.key, { url: e.target.value })}
                maxLength={MAX_URL_LENGTH} placeholder="https://…" containerClassName="col-span-2 sm:col-span-full" />
            </div>
          ))}
          {rows.length < MAX_EXERCISES && (
            <Button variant="ghost" size="sm" leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setRows((list) => [...list, newRow()])}>
              {t('adminOps.timetable.addExercise')}
            </Button>
          )}
        </fieldset>

        <Textarea label={t('adminOps.timetable.notes')} optional rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder={t('adminOps.timetable.notesPlaceholder')} />
        <FormGrid>
          <Switch label={t('adminOps.timetable.showToMembers')} description={t('adminOps.timetable.showToMembersHint')} checked={active} onChange={(e) => setActive(e.target.checked)} />
          <Input label={t('adminOps.timetable.order')} hint={t('adminOps.timetable.orderHint')} inputMode="numeric" value={sortOrder} onChange={(e) => setSortOrder(e.target.value.replace(/[^\d-]/g, ''))} maxLength={5} />
        </FormGrid>
      </form>
    </Dialog>
  );
}

/** Copies an entry to another day. */
export function DuplicateEntryDialog({ entry, onClose }: { entry: TimetableEntry; onClose: () => void }) {
  const t = useT();
  const invalidate = useInvalidateTimetable();
  const [day, setDay] = useState(String(entry.day_of_week === 6 ? 0 : entry.day_of_week + 1));
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t('adminOps.timetable.duplicateDialog')}
      description={`${entry.title} · ${timeRange(entry)} (${dayName(entry.day_of_week)})`}
      confirmLabel={t('adminOps.timetable.duplicate')}
      onConfirm={async () => {
        try {
          const copy = await api.timetable.duplicate(entry.id, Number(day));
          invalidate();
          notify.success(t('adminOps.timetable.duplicated'), `${dayName(copy.day_of_week)} · ${timeRange(copy)}`);
        } catch (error) {
          notify.error(t('adminOps.timetable.duplicateFailed'), userMessageForError(error));
          throw error;
        }
      }}
    >
      <Select label={t('adminOps.timetable.copyTo')} value={day} onChange={(e) => setDay(e.target.value)} options={dayOptions()} />
    </ConfirmDialog>
  );
}

export function DeleteEntryDialog({ entry, onClose }: { entry: TimetableEntry; onClose: () => void }) {
  const t = useT();
  const invalidate = useInvalidateTimetable();
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t('adminOps.timetable.deleteDialog')}
      description={t('adminOps.timetable.deleteDescription', { title: entry.title, day: dayName(entry.day_of_week), time: timeRange(entry) })}
      confirmLabel={t('adminOps.timetable.delete')}
      destructive
      requireReason={false}
      onConfirm={async () => {
        try {
          await api.timetable.remove(entry.id);
          invalidate();
          notify.success(t('adminOps.timetable.deleted'), entry.title);
        } catch (error) {
          notify.error(t('adminOps.timetable.deleteFailed'), userMessageForError(error));
          throw error;
        }
      }}
    />
  );
}

/** Who may change the timetable, in the current language. */
export function timetableRuleText(): string {
  return translate('adminOps.timetable.ruleText');
}

/**
 * Same text as a live binding for older importers (staff/Timetable.tsx): it is updated whenever the language
 * changes (after the new dictionary has loaded), and the app re-renders below <LanguageRoot> on a switch.
 */
export let TIMETABLE_RULE_TEXT = timetableRuleText();
subscribeLanguage(() => {
  TIMETABLE_RULE_TEXT = timetableRuleText();
});

/** Small state machine for the page-level dialogs. */
export type TimetableAction =
  | { kind: 'edit'; entry: TimetableEntry | null; defaults?: TimetableEntryDialogProps['defaults'] }
  | { kind: 'duplicate' | 'delete'; entry: TimetableEntry }
  | null;

export function TimetableActionDialogs({ action, onClose }: { action: TimetableAction; onClose: () => void }) {
  if (!action) return null;
  if (action.kind === 'edit') return <TimetableEntryDialog entry={action.entry} defaults={action.defaults} onClose={onClose} />;
  if (action.kind === 'duplicate') return <DuplicateEntryDialog entry={action.entry} onClose={onClose} />;
  return <DeleteEntryDialog entry={action.entry} onClose={onClose} />;
}
