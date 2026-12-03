import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, FileDown, FileSpreadsheet, Pencil, Plus } from 'lucide-react';
import { api } from '@/lib/api/client';
import { addDaysToDate, formatDate, formatTime, gymToday, monthKey } from '@/lib/dates';
import {
  Button,
  Chip,
  DataTable,
  DateInput,
  FilterBar,
  IconButton,
  ListItem,
  Notice,
  PageHeader,
  PermissionDenied,
  Select,
  StatusChip,
  Tabs,
  type DataTableColumn,
} from '@/components/ui';
import type { AttendanceMonthSummary, AttendanceRecord, StaffProfile } from '@/types/domain';
import { TotalsStrip, downloadText, toCsv, usePdfDelivery, usePermissions, useUrlFilters } from './finance/shared';
import { CorrectionDialog, ManualEntryDialog, formatHours } from './ops/AttendanceDialogs';

type ExceptionKind = 'missed_checkout' | 'duplicate_punch' | 'corrected' | 'open_shift';
const EXCEPTION_LABEL: Record<ExceptionKind, string> = {
  missed_checkout: 'Missed check-out',
  duplicate_punch: 'Duplicate punch',
  corrected: 'Corrected',
  open_shift: 'Still checked in',
};

interface ExceptionRow { record: AttendanceRecord; kinds: ExceptionKind[] }

function classify(records: AttendanceRecord[], splitShifts: boolean, today: string): ExceptionRow[] {
  const perStaffDay = new Map<string, number>();
  for (const r of records) {
    const key = `${r.staff_id}|${r.attendance_date}`;
    perStaffDay.set(key, (perStaffDay.get(key) ?? 0) + 1);
  }
  const out: ExceptionRow[] = [];
  for (const r of records) {
    const kinds: ExceptionKind[] = [];
    if (r.check_in_at && !r.check_out_at) kinds.push(r.attendance_date < today ? 'missed_checkout' : 'open_shift');
    const n = perStaffDay.get(`${r.staff_id}|${r.attendance_date}`) ?? 0;
    if (n > (splitShifts ? 2 : 1)) kinds.push('duplicate_punch');
    if (r.is_corrected) kinds.push('corrected');
    if (kinds.length) out.push({ record: r, kinds });
  }
  return out;
}

export default function AdminAttendance() {
  const perms = usePermissions();
  const today = gymToday();
  const { values, set } = useUrlFilters({ tab: 'daily', view: '', date: today, month: monthKey(today), staff: '' });
  // Dashboard links use `?view=exceptions`; fold it into `tab` so both spellings work.
  useEffect(() => {
    if (values.view && ['daily', 'exceptions', 'monthly'].includes(values.view)) set({ tab: values.view, view: '' });
  }, [values.view, set]);
  const [correcting, setCorrecting] = useState<AttendanceRecord | null>(null);
  const [manual, setManual] = useState<{ staffId?: string } | null>(null);
  const pdf = usePdfDelivery();
  const enabled = perms.isAdmin;

  const staff = useQuery({ queryKey: ['staff'], queryFn: () => api.staff.list(), enabled });
  const settings = useQuery({ queryKey: ['attendance', 'settings'], queryFn: () => api.attendance.settings(), enabled, staleTime: 5 * 60_000 });
  const daily = useQuery({ queryKey: ['attendance', 'daily', values.date], queryFn: () => api.attendance.daily(values.date), enabled: enabled && values.tab !== 'monthly' });
  const exceptions = useQuery({ queryKey: ['attendance', 'exceptions', values.date], queryFn: () => api.attendance.exceptions(values.date), enabled: enabled && values.tab === 'exceptions' });
  const monthly = useQuery({
    queryKey: ['attendance', 'monthly', values.month, values.staff],
    queryFn: () => api.attendance.monthly(values.month, values.staff || undefined),
    enabled: enabled && values.tab === 'monthly',
  });

  const split = Boolean(settings.data?.split_shifts_enabled);
  const exceptionRows = useMemo(() => {
    const merged = new Map<string, AttendanceRecord>();
    for (const r of [...(exceptions.data ?? []), ...(daily.data ?? [])]) merged.set(r.id, r);
    return classify([...merged.values()], split, today).sort((a, b) => b.record.attendance_date.localeCompare(a.record.attendance_date));
  }, [exceptions.data, daily.data, split, today]);
  const openExceptionCount = exceptionRows.filter((e) => e.kinds.some((k) => k === 'missed_checkout' || k === 'duplicate_punch')).length;

  const notCheckedIn: StaffProfile[] = useMemo(() => {
    if (!daily.data || !staff.data) return [];
    const seen = new Set(daily.data.map((r) => r.staff_id));
    return staff.data.filter((s) => s.employment_status === 'active' && !seen.has(s.id) && s.joining_date <= values.date);
  }, [daily.data, staff.data, values.date]);

  if (!enabled) return <PermissionDenied description="Attendance review is available to the gym administrator." backTo="/" />;

  const dailyStats = (() => {
    const rows = daily.data ?? [];
    const present = rows.filter((r) => ['present', 'late', 'half_day'].includes(r.status));
    return {
      present: new Set(present.map((r) => r.staff_id)).size,
      late: rows.filter((r) => r.status === 'late').length,
      leave: rows.filter((r) => r.status === 'leave' || r.status === 'absent').length,
      minutes: rows.reduce((s, r) => s + (r.worked_minutes ?? 0), 0),
    };
  })();

  const correctBtn = (r: AttendanceRecord) => (
    <Button size="sm" variant="ghost" leftIcon={<Pencil aria-hidden className="size-4" />} onClick={(e) => { e.stopPropagation(); setCorrecting(r); }} aria-label={`Correct attendance for ${r.staff_name ?? ''}`}>Correct</Button>
  );

  const statusCell = (r: AttendanceRecord) => (
    <div className="flex flex-col items-start gap-1">
      <StatusChip status={r.status} kind="attendance" />
      {(r.late_minutes ?? 0) > 0 && <span className="text-xs text-warn-fg tabular">{r.late_minutes} min late</span>}
      {r.is_corrected && <Chip tone="info">Corrected</Chip>}
    </div>
  );

  const dailyColumns: DataTableColumn<AttendanceRecord>[] = [
    { id: 'staff', header: 'Staff', sortable: true, sortValue: (r) => r.staff_name ?? '', cell: (r) => <div><div className="font-medium text-fg">{r.staff_name}</div><div className="text-xs text-muted tabular">{r.staff_code}{split && r.shift_no ? ` · shift ${r.shift_no}` : ''}</div></div> },
    { id: 'in', header: 'Check-in', cell: (r) => <span className="tabular">{formatTime(r.check_in_at)}</span> },
    {
      id: 'out', header: 'Check-out',
      cell: (r) => (r.check_in_at && !r.check_out_at
        ? <StatusChip status={r.attendance_date < today ? 'missed' : 'checked_in'} kind="attendance" label={r.attendance_date < today ? 'Missed' : 'Still in'} tone={r.attendance_date < today ? 'danger' : 'info'} />
        : <span className="tabular">{formatTime(r.check_out_at)}</span>),
    },
    { id: 'hours', header: 'Hours', numeric: true, sortable: true, sortValue: (r) => r.worked_minutes ?? -1, cell: (r) => formatHours(r.worked_minutes) },
    { id: 'status', header: 'Status', cell: statusCell },
    { id: 'note', header: 'Correction note', hideBelow: 'xl', cell: (r) => <span className="line-clamp-2 text-muted">{r.correction_note ?? r.notes ?? '—'}</span> },
    { id: 'actions', header: <span className="sr-only">Actions</span>, align: 'right', cell: correctBtn },
  ];

  const exceptionColumns: DataTableColumn<ExceptionRow>[] = [
    { id: 'date', header: 'Date', cell: (e) => <span className="tabular">{formatDate(e.record.attendance_date)}</span> },
    { id: 'staff', header: 'Staff', cell: (e) => <div className="font-medium text-fg">{e.record.staff_name}</div> },
    { id: 'issue', header: 'Issue', cell: (e) => <div className="flex flex-wrap gap-1">{e.kinds.map((k) => <Chip key={k} tone={k === 'corrected' ? 'info' : k === 'open_shift' ? 'neutral' : 'danger'}>{EXCEPTION_LABEL[k]}</Chip>)}</div> },
    { id: 'punches', header: 'Punches', hideBelow: 'md', cell: (e) => <span className="tabular">{formatTime(e.record.check_in_at)} – {formatTime(e.record.check_out_at)}</span> },
    { id: 'status', header: 'Status', hideBelow: 'md', cell: (e) => statusCell(e.record) },
    { id: 'actions', header: <span className="sr-only">Actions</span>, align: 'right', cell: (e) => correctBtn(e.record) },
  ];

  const monthlyColumns: DataTableColumn<AttendanceMonthSummary>[] = [
    { id: 'staff', header: 'Staff', sortable: true, sortValue: (s) => s.staff_name, cell: (s) => <div><div className="font-medium text-fg">{s.staff_name}</div><div className="text-xs text-muted tabular">{s.staff_code}</div></div> },
    { id: 'working', header: 'Working days', numeric: true, cell: (s) => s.working_days },
    { id: 'present', header: 'Present', numeric: true, sortable: true, sortValue: (s) => s.present_days, cell: (s) => s.present_days },
    { id: 'late', header: 'Late', numeric: true, sortable: true, sortValue: (s) => s.late_marks, cell: (s) => <span className={s.late_marks > 0 ? 'text-warn-fg' : ''}>{s.late_marks}</span> },
    { id: 'half', header: 'Half day', numeric: true, cell: (s) => s.half_days },
    { id: 'absent', header: 'Absent', numeric: true, sortable: true, sortValue: (s) => s.absent_days, cell: (s) => <span className={s.absent_days > 0 ? 'text-danger-fg' : ''}>{s.absent_days}</span> },
    { id: 'leave', header: 'Leave', numeric: true, cell: (s) => s.leave_days },
    { id: 'off', header: 'Weekly off', numeric: true, hideBelow: 'md', cell: (s) => s.weekly_offs },
    { id: 'hours', header: 'Hours', numeric: true, sortable: true, sortValue: (s) => s.recorded_hours, cell: (s) => s.recorded_hours.toFixed(1) },
  ];

  const exportCsv = () => {
    const rows = monthly.data ?? [];
    const csv = toCsv(
      ['Staff ID', 'Name', 'Working days', 'Present', 'Late', 'Half day', 'Absent', 'Leave', 'Weekly off', 'Recorded hours'],
      rows.map((s) => [s.staff_code, s.staff_name, s.working_days, s.present_days, s.late_marks, s.half_days, s.absent_days, s.leave_days, s.weekly_offs, s.recorded_hours.toFixed(2)]),
    );
    downloadText(`staff-attendance-${values.month}.csv`, csv);
  };

  const shiftDate = (days: number) => {
    const next = addDaysToDate(values.date, days);
    if (next <= today) set({ date: next });
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Attendance"
        description="Review daily punches, resolve exceptions with a reason, and export monthly summaries"
        actions={<Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setManual({})} disabled={!staff.data}>Add entry</Button>}
      />
      <Tabs
        label="Attendance sections"
        value={values.tab}
        onValueChange={(tab) => set({ tab })}
        items={[
          { value: 'daily', label: 'Daily' },
          { value: 'exceptions', label: 'Exceptions', count: values.tab === 'exceptions' || exceptions.data ? openExceptionCount : undefined },
          { value: 'monthly', label: 'Monthly summary' },
        ]}
      />

      {values.tab !== 'monthly' && (
        <div className="flex flex-wrap items-end gap-2">
          <IconButton label="Previous day" icon={<ChevronLeft aria-hidden className="size-5" />} onClick={() => shiftDate(-1)} />
          <DateInput label="Date" value={values.date} max={today} onChange={(e) => e.target.value && set({ date: e.target.value })} containerClassName="w-44" />
          <IconButton label="Next day" icon={<ChevronRight aria-hidden className="size-5" />} onClick={() => shiftDate(1)} disabled={values.date >= today} />
          {values.date !== today && <Button variant="link" onClick={() => set({ date: today })}>Today</Button>}
          {settings.data && <span className="ml-auto text-xs text-muted">Late after <span className="tabular">{settings.data.late_after}</span>{split ? ' · split shifts on' : ''}</span>}
        </div>
      )}

      {values.tab === 'daily' && (
        <>
          <TotalsStrip
            items={[
              { label: 'Present', value: daily.isPending ? '…' : `${dailyStats.present}/${staff.data?.filter((s) => s.employment_status === 'active').length ?? '—'}`, tone: 'positive' },
              { label: 'Late', value: daily.isPending ? '…' : String(dailyStats.late), tone: dailyStats.late ? 'warn' : 'default' },
              { label: 'Leave / absent', value: daily.isPending ? '…' : String(dailyStats.leave) },
              { label: 'Recorded hours', value: daily.isPending ? '…' : formatHours(dailyStats.minutes) },
            ]}
          />
          <DataTable
            caption={`Attendance for ${formatDate(values.date)}`}
            columns={dailyColumns}
            rows={daily.data}
            getRowId={(r) => r.id}
            loading={daily.isPending}
            error={daily.error}
            onRetry={() => void daily.refetch()}
            defaultSort={{ id: 'staff', direction: 'asc' }}
            emptyTitle="No punches for this day"
            emptyDescription="Staff check-ins appear here as they happen."
            renderMobileRow={(r) => (
              <ListItem title={r.staff_name ?? '—'} subtitle={<span className="tabular">{formatTime(r.check_in_at)} – {formatTime(r.check_out_at)} · {formatHours(r.worked_minutes)}</span>} trailing={<StatusChip status={r.status} kind="attendance" />} onClick={() => setCorrecting(r)} />
            )}
          />
          {notCheckedIn.length > 0 && (
            <Notice tone="warn" title={`${notCheckedIn.length} active staff with no entry`}>
              <ul className="mt-1 flex flex-wrap gap-2">
                {notCheckedIn.map((s) => (
                  <li key={s.id}>
                    <Button size="sm" variant="outline" onClick={() => setManual({ staffId: s.id })} aria-label={`Add entry for ${s.full_name}`}>{s.full_name} · add entry</Button>
                  </li>
                ))}
              </ul>
            </Notice>
          )}
        </>
      )}

      {values.tab === 'exceptions' && (
        <>
          <p className="text-sm text-muted">Missed check-outs and duplicate punches need a correction with a reason before the day is closed. Recent corrections are listed for reference.</p>
          <DataTable
            caption="Attendance exceptions"
            columns={exceptionColumns}
            rows={exceptions.data ? exceptionRows : undefined}
            getRowId={(e) => e.record.id}
            loading={exceptions.isPending}
            error={exceptions.error}
            onRetry={() => void exceptions.refetch()}
            emptyTitle="No exceptions"
            emptyDescription="Every punch has a matching check-out. Nothing to review."
            pageSize={25}
            renderMobileRow={(e) => (
              <ListItem title={e.record.staff_name ?? '—'} subtitle={<span className="tabular">{formatDate(e.record.attendance_date)} · {e.kinds.map((k) => EXCEPTION_LABEL[k]).join(', ')}</span>} onClick={() => setCorrecting(e.record)} />
            )}
          />
        </>
      )}

      {values.tab === 'monthly' && (
        <>
          <FilterBar
            activeCount={values.staff ? 1 : 0}
            onClear={() => set({ staff: '' })}
            actions={
              <>
                <Button variant="secondary" leftIcon={<FileSpreadsheet aria-hidden className="size-4" />} onClick={exportCsv} disabled={!monthly.data?.length || !perms.export_reports}>CSV</Button>
                <Button variant="secondary" leftIcon={<FileDown aria-hidden className="size-4" />} disabled={!monthly.data?.length || !perms.export_reports} loading={pdf.pendingKey === 'pdf'}
                  onClick={() => void pdf.run('pdf', () => api.reports.exportPdf('staff_attendance', { month: values.month, staff_id: values.staff || undefined }), 'download')}>PDF</Button>
              </>
            }
          >
            <DateInput type="month" aria-label="Month" value={values.month} max={monthKey(today)} onChange={(e) => e.target.value && set({ month: e.target.value })} className="sm:w-44" />
            <Select aria-label="Staff member" value={values.staff} onChange={(e) => set({ staff: e.target.value })} className="sm:w-56"
              options={[{ value: '', label: 'All staff' }, ...(staff.data ?? []).map((s) => ({ value: s.id, label: `${s.full_name} (${s.staff_code})` }))]} />
          </FilterBar>
          {!perms.export_reports && <p className="text-xs text-muted">Exports need the “export reports” permission.</p>}
          <DataTable
            caption={`Monthly attendance summary for ${values.month}`}
            columns={monthlyColumns}
            rows={monthly.data}
            getRowId={(s) => s.staff_id}
            loading={monthly.isPending}
            error={monthly.error}
            onRetry={() => void monthly.refetch()}
            defaultSort={{ id: 'staff', direction: 'asc' }}
            emptyTitle="No attendance for this month"
            emptyDescription="Choose another month or check that staff are recording attendance."
            renderMobileRow={(s) => (
              <ListItem title={s.staff_name} subtitle={<span className="tabular">Present {s.present_days}/{s.working_days} · late {s.late_marks} · absent {s.absent_days} · leave {s.leave_days}</span>} trailing={<span className="tabular font-semibold">{s.recorded_hours.toFixed(1)} h</span>} />
            )}
          />
          <p className="text-xs text-muted">Totals include approved corrections. Present days count present, late and half-day entries.</p>
        </>
      )}

      {correcting && <CorrectionDialog record={correcting} onClose={() => setCorrecting(null)} />}
      {manual && staff.data && <ManualEntryDialog staff={staff.data} date={values.date} staffId={manual.staffId} onClose={() => setManual(null)} />}
    </div>
  );
}
