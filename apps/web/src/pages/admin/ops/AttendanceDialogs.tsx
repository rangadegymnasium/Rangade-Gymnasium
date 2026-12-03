import type React from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatDate, formatDateTime, gymToday } from '@/lib/dates';
import { Button, DateInput, Dialog, Notice, Select, StatusChip, Textarea, notify } from '@/components/ui';
import type { AttendanceCorrectionEntry, AttendanceRecord, AttendanceStatus, StaffProfile } from '@/types/domain';
import { errorText } from '../finance/shared';

export const ATTENDANCE_STATUS_OPTIONS: Array<{ value: AttendanceStatus; label: string }> = [
  { value: 'present', label: 'Present' },
  { value: 'late', label: 'Late' },
  { value: 'half_day', label: 'Half day' },
  { value: 'absent', label: 'Absent' },
  { value: 'leave', label: 'Leave' },
  { value: 'weekly_off', label: 'Weekly off' },
];
const STATUS_LABEL = Object.fromEntries(ATTENDANCE_STATUS_OPTIONS.map((o) => [o.value, o.label])) as Record<AttendanceStatus, string>;

const istTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** ISO timestamp → "HH:MM" in IST ('' when null). */
export function toIstHHMM(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : istTime.format(d);
}

export function formatHours(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return '—';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

function minutesBetween(a: string, b: string): number | null {
  if (!/^\d{2}:\d{2}$/.test(a) || !/^\d{2}:\d{2}$/.test(b)) return null;
  const [ah, am] = a.split(':').map(Number);
  const [bh, bm] = b.split(':').map(Number);
  return (bh! * 60 + bm!) - (ah! * 60 + am!);
}

const timeField = z.string().refine((v) => v === '' || /^\d{2}:\d{2}$/.test(v), 'Use HH:MM');
const presentStatuses: AttendanceStatus[] = ['present', 'late', 'half_day'];

const correctionSchema = z.object({
  status: z.enum(['present', 'late', 'half_day', 'absent', 'leave', 'weekly_off']),
  check_in: timeField,
  check_out: timeField,
  reason: z.string().trim().min(5, 'A reason is required for every correction (at least 5 characters)').max(500),
}).superRefine((v, ctx) => {
  if (v.check_in && v.check_out) {
    const mins = minutesBetween(v.check_in, v.check_out);
    if (mins !== null && mins <= 0) ctx.addIssue({ code: 'custom', path: ['check_out'], message: 'Check-out must be after check-in' });
  }
  if (presentStatuses.includes(v.status) && !v.check_in) {
    ctx.addIssue({ code: 'custom', path: ['check_in'], message: 'Enter the check-in time for a working day' });
  }
});
type CorrectionForm = z.infer<typeof correctionSchema>;

function invalidate(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ['attendance', 'staff', 'dashboard']) void qc.invalidateQueries({ queryKey: [key] });
}

function ValueCell({ label, before, after }: { label: string; before: React.ReactNode; after: React.ReactNode }) {
  return (
    <tr>
      <th scope="row" className="py-1.5 pr-3 text-left text-xs font-medium uppercase tracking-wide text-muted">{label}</th>
      <td className="py-1.5 pr-2 tabular text-muted">{before}</td>
      <td aria-hidden className="py-1.5 pr-2 text-muted"><ArrowRight className="size-4" /></td>
      <td className="py-1.5 font-semibold tabular text-fg">{after}</td>
    </tr>
  );
}

export function CorrectionDialog({ record, onClose }: { record: AttendanceRecord; onClose: () => void }) {
  const qc = useQueryClient();
  const original = { status: record.status, check_in: toIstHHMM(record.check_in_at), check_out: toIstHHMM(record.check_out_at) };
  const { register, handleSubmit, control, formState: { errors } } = useForm<CorrectionForm>({
    resolver: zodResolver(correctionSchema),
    defaultValues: { ...original, reason: '' },
    mode: 'onTouched',
  });
  const v = useWatch({ control });
  const newMins = v.check_in && v.check_out ? minutesBetween(v.check_in, v.check_out) : null;
  const unchanged = v.status === original.status && v.check_in === original.check_in && v.check_out === original.check_out;

  const save = useMutation({
    mutationFn: (f: CorrectionForm) => api.attendance.correct({
      attendance_id: record.id,
      status: f.status,
      // Only send times that changed; the server keeps the existing value for omitted fields.
      check_in_at: f.check_in && f.check_in !== original.check_in ? f.check_in : undefined,
      check_out_at: f.check_out && f.check_out !== original.check_out ? f.check_out : undefined,
      reason: f.reason.trim(),
    }),
    meta: { silentError: true },
    onSuccess: () => { notify.success('Attendance corrected', 'The original entry is kept in the audit history.'); invalidate(qc); onClose(); },
  });

  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title="Correct attendance"
      description={<>{record.staff_name} · <span className="tabular">{formatDate(record.attendance_date)}</span>{record.shift_no && record.shift_no > 1 ? ` · shift ${record.shift_no}` : ''}</>}
      size="lg"
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button type="submit" form="correct-form" loading={save.isPending} disabled={unchanged}>Save correction</Button>
        </>
      }
    >
      <form id="correct-form" noValidate onSubmit={handleSubmit((f) => save.mutate(f))} className="space-y-4 pb-2">
        <div className="grid gap-4 sm:grid-cols-3">
          <Select label="Status" required options={ATTENDANCE_STATUS_OPTIONS} {...register('status')} error={errors.status?.message} />
          <DateInput type="time" label="Check-in (IST)" {...register('check_in')} error={errors.check_in?.message} />
          <DateInput type="time" label="Check-out (IST)" {...register('check_out')} error={errors.check_out?.message} />
        </div>
        <div className="rounded-xl border border-line p-3">
          <table className="w-full text-sm">
            <caption className="mb-1 text-left text-sm font-semibold text-fg">Original → corrected</caption>
            <tbody>
              <ValueCell label="Status" before={STATUS_LABEL[original.status]} after={STATUS_LABEL[(v.status ?? original.status) as AttendanceStatus]} />
              <ValueCell label="Check-in" before={original.check_in || '—'} after={v.check_in || original.check_in || '—'} />
              <ValueCell label="Check-out" before={original.check_out || '—'} after={v.check_out || original.check_out || '—'} />
              <ValueCell label="Hours" before={formatHours(record.worked_minutes)} after={newMins !== null && newMins > 0 ? formatHours(newMins) : '—'} />
            </tbody>
          </table>
          <p className="mt-2 text-xs text-muted">The original punch is never overwritten in history: it is saved with your name, the time and your reason.</p>
        </div>
        {record.is_corrected && <CorrectionHistory attendanceId={record.id} />}
        <Textarea label="Reason for correction" required {...register('reason')} error={errors.reason?.message} placeholder="e.g. Forgot to check out; confirmed shift end with the trainer" />
        {save.isError && <Notice tone="danger" title="Not saved">{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}

function describeValues(values: Partial<AttendanceRecord>): string {
  const parts: string[] = [];
  if (values.status) parts.push(STATUS_LABEL[values.status] ?? values.status);
  if ('check_in_at' in values || 'check_out_at' in values) parts.push(`${toIstHHMM(values.check_in_at) || '—'} – ${toIstHHMM(values.check_out_at) || '—'}`);
  return parts.join(' · ') || '—';
}

/** Earlier corrections of this entry: original vs corrected values, who, when and why (FR-21). */
export function CorrectionHistory({ attendanceId }: { attendanceId: string }) {
  const history = useQuery({ queryKey: ['attendance', 'corrections', attendanceId], queryFn: () => api.attendance.corrections(attendanceId) });
  return (
    <section aria-labelledby={`corr-history-${attendanceId}`} className="rounded-xl border border-line p-3">
      <h3 id={`corr-history-${attendanceId}`} className="mb-2 text-sm font-semibold text-fg">Correction history</h3>
      {history.isPending && <p className="text-sm text-muted">Loading…</p>}
      {history.isError && (
        <Notice tone="danger" action={<Button size="sm" variant="secondary" onClick={() => void history.refetch()}>Retry</Button>}>{errorText(history.error)}</Notice>
      )}
      {history.data && history.data.length === 0 && <p className="text-sm text-muted">No earlier corrections were found for this entry.</p>}
      {history.data && history.data.length > 0 && (
        <ol className="space-y-2">
          {history.data.map((c: AttendanceCorrectionEntry) => (
            <li key={c.id} className="text-sm">
              <div className="flex flex-wrap items-center gap-x-2 tabular">
                <span className="text-muted">{describeValues(c.old_values)}</span>
                <ArrowRight aria-label="changed to" className="size-4 text-muted" />
                <span className="font-semibold text-fg">{describeValues(c.new_values)}</span>
              </div>
              <p className="text-muted">{c.reason}</p>
              <p className="text-xs text-muted"><span className="tabular">{formatDateTime(c.created_at)}</span> · {c.corrected_by_name ?? 'Unknown'}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

const manualSchema = z.object({
  staff_id: z.string().min(1, 'Choose a staff member'),
  attendance_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date').refine((d) => d <= gymToday(), 'Date can’t be in the future'),
  status: z.enum(['present', 'late', 'half_day', 'absent', 'leave', 'weekly_off']),
  check_in: timeField,
  check_out: timeField,
  reason: z.string().trim().min(5, 'Enter a reason (at least 5 characters)').max(500),
}).superRefine((v, ctx) => {
  if (presentStatuses.includes(v.status) && !v.check_in) ctx.addIssue({ code: 'custom', path: ['check_in'], message: 'Enter the check-in time' });
  if (v.check_in && v.check_out) {
    const mins = minutesBetween(v.check_in, v.check_out);
    if (mins !== null && mins <= 0) ctx.addIssue({ code: 'custom', path: ['check_out'], message: 'Check-out must be after check-in' });
  }
});
type ManualForm = z.infer<typeof manualSchema>;

export function ManualEntryDialog({ staff, date, staffId, onClose }: { staff: StaffProfile[]; date: string; staffId?: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { register, handleSubmit, control, formState: { errors } } = useForm<ManualForm>({
    resolver: zodResolver(manualSchema),
    defaultValues: { staff_id: staffId ?? '', attendance_date: date, status: 'leave', check_in: '', check_out: '', reason: '' },
    mode: 'onTouched',
  });
  const status = useWatch({ control, name: 'status' });
  const working = presentStatuses.includes(status);
  const save = useMutation({
    mutationFn: (f: ManualForm) => api.attendance.createManual({
      staff_id: f.staff_id,
      attendance_date: f.attendance_date,
      status: f.status,
      check_in_at: working && f.check_in ? f.check_in : undefined,
      check_out_at: working && f.check_out ? f.check_out : undefined,
      reason: f.reason.trim(),
    }),
    meta: { silentError: true },
    onSuccess: () => { notify.success('Attendance entry added'); invalidate(qc); onClose(); },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      title="Add attendance entry"
      description="For leave, absence, a weekly off or a missed check-in. The entry is marked as an admin entry with your reason."
      dismissible={!save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button type="submit" form="manual-form" loading={save.isPending}>Add entry</Button>
        </>
      }
    >
      <form id="manual-form" noValidate onSubmit={handleSubmit((f) => save.mutate(f))} className="space-y-4 pb-2">
        <Select label="Staff member" required placeholder="Choose staff"
          options={staff.filter((s) => s.employment_status === 'active').map((s) => ({ value: s.id, label: `${s.full_name} (${s.staff_code})` }))}
          {...register('staff_id')} error={errors.staff_id?.message} />
        <div className="grid gap-4 sm:grid-cols-2">
          <DateInput label="Date" required max={gymToday()} {...register('attendance_date')} error={errors.attendance_date?.message} />
          <Select label="Status" required options={ATTENDANCE_STATUS_OPTIONS} {...register('status')} error={errors.status?.message} />
          {working && <DateInput type="time" label="Check-in (IST)" required {...register('check_in')} error={errors.check_in?.message} />}
          {working && <DateInput type="time" label="Check-out (IST)" optional {...register('check_out')} error={errors.check_out?.message} />}
        </div>
        <div className="flex items-center gap-2 text-sm text-muted">Will be recorded as <StatusChip status={status} kind="attendance" /></div>
        <Textarea label="Reason" required {...register('reason')} error={errors.reason?.message} />
        {save.isError && <Notice tone="danger" title="Not saved">{errorText(save.error)}</Notice>}
      </form>
    </Dialog>
  );
}
