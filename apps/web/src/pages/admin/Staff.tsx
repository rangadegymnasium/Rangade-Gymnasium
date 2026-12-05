import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Clock, IndianRupee, KeyRound, LogOut, MessageCircle, Pencil, Plus, ShieldCheck, UserCheck, UserMinus, UserX } from 'lucide-react';
import { api } from '@/lib/api/client';
import { formatDate, formatTime } from '@/lib/dates';
import {
  Button,
  Card,
  Chip,
  DataTable,
  DescriptionList,
  FilterBar,
  ListItem,
  PageHeader,
  PermissionDenied,
  SectionHeader,
  Select,
  StatusChip,
  type DataTableColumn,
} from '@/components/ui';
import type { AccountStatus, StaffProfile } from '@/types/domain';
import { useDebouncedUrlSearch, usePermissions, useUrlFilters } from './finance/shared';
import {
  AccountStatusDialog,
  HealthAccessDialog,
  PERMISSION_LABEL,
  ResetStaffPasswordDialog,
  RevokeSessionsDialog,
  StaffFormDialog,
  grantedPermissions,
  hasHealthAccess,
  visibleStaffEmail,
} from './ops/StaffDialogs';
import { WhatsappAccessDialog } from './whatsapp/WhatsappAccessDialog';
import { SalaryDialog } from './payroll/PayrollDialogs';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

type Action =
  | { kind: 'edit'; staff: StaffProfile | null }
  | { kind: 'status'; staff: StaffProfile; status: Exclude<AccountStatus, 'invited'> }
  | { kind: 'health' | 'password' | 'revoke' | 'whatsapp' | 'salary'; staff: StaffProfile }
  | null;

export default function AdminStaff() {
  const perms = usePermissions();
  const { values, set } = useUrlFilters({ q: '', status: 'all', action: '' });
  const [search, setSearch] = useDebouncedUrlSearch(values.q, (q) => set({ q }));
  const [action, setAction] = useState<Action>(null);
  const canManage = perms.isAdmin && perms.manage_staff;

  const staff = useQuery({ queryKey: ['staff'], queryFn: () => api.staff.list(), enabled: canManage });
  // Dashboard quick action: /admin/staff?action=new
  const creatingFromLink = values.action === 'new';
  const closeEdit = () => { setAction(null); if (values.action) set({ action: '' }); };
  const settings = useQuery({ queryKey: ['attendance', 'settings'], queryFn: () => api.attendance.settings(), enabled: canManage, staleTime: 5 * 60_000 });

  const rows = useMemo(() => {
    const q = values.q.trim().toLowerCase();
    return (staff.data ?? []).filter((s) => {
      if (values.status !== 'all' && s.employment_status !== values.status && s.account_status !== values.status) return false;
      if (!q) return true;
      return [s.full_name, s.staff_code, s.phone, visibleStaffEmail(s.email), s.designation].some((v) => v?.toLowerCase().includes(q));
    });
  }, [staff.data, values.q, values.status]);

  if (!canManage) return <PermissionDenied description="Staff profiles are managed by the gym administrator." backTo="/" />;

  const counts = {
    active: (staff.data ?? []).filter((s) => s.employment_status === 'active').length,
    present: (staff.data ?? []).filter((s) => s.today_attendance?.check_in_at).length,
  };

  const actions = (s: StaffProfile) => {
    const status = s.account_status;
    return (
      <div className="flex flex-wrap justify-end gap-1" onClick={(e) => e.stopPropagation()}>
        <Button size="sm" variant="ghost" aria-label={`Edit ${s.full_name}`} onClick={() => setAction({ kind: 'edit', staff: s })}><Pencil aria-hidden className="size-4" /></Button>
        <Button size="sm" variant="ghost" aria-label={`Salary for ${s.full_name}`} onClick={() => setAction({ kind: 'salary', staff: s })}><IndianRupee aria-hidden className="size-4" /></Button>
        <Button size="sm" variant="ghost" aria-label={`Health access for ${s.full_name}`} onClick={() => setAction({ kind: 'health', staff: s })}><ShieldCheck aria-hidden className="size-4" /></Button>
        {s.role !== 'admin' && <Button size="sm" variant="ghost" aria-label={`WhatsApp queue access for ${s.full_name}`} onClick={() => setAction({ kind: 'whatsapp', staff: s })}><MessageCircle aria-hidden className="size-4" /></Button>}
        {s.role !== 'admin' && status !== 'deactivated' && (
          <Button size="sm" variant="ghost" aria-label={`Reset password for ${s.full_name}`} onClick={() => setAction({ kind: 'password', staff: s })}><KeyRound aria-hidden className="size-4" /></Button>
        )}
        {status === 'active' && (
          <Button size="sm" variant="ghost" aria-label={`Sign ${s.full_name} out of all devices`} onClick={() => setAction({ kind: 'revoke', staff: s })}><LogOut aria-hidden className="size-4" /></Button>
        )}
        {(status === 'suspended' || status === 'deactivated') && (
          <Button size="sm" variant="outline" leftIcon={<UserCheck aria-hidden className="size-4" />} onClick={() => setAction({ kind: 'status', staff: s, status: 'active' })}>Activate</Button>
        )}
        {status === 'active' && (
          <Button size="sm" variant="ghost" aria-label={`Suspend ${s.full_name}`} onClick={() => setAction({ kind: 'status', staff: s, status: 'suspended' })}><UserMinus aria-hidden className="size-4" /></Button>
        )}
        {status !== 'deactivated' && (
          <Button size="sm" variant="ghost" aria-label={`Deactivate ${s.full_name}`} onClick={() => setAction({ kind: 'status', staff: s, status: 'deactivated' })}><UserX aria-hidden className="size-4" /></Button>
        )}
      </div>
    );
  };

  const todayCell = (s: StaffProfile) => {
    const r = s.today_attendance;
    if (!r?.check_in_at) return <StatusChip status="not_checked_in" kind="attendance" />;
    return (
      <div className="flex flex-col items-start gap-0.5">
        <StatusChip status={r.check_out_at ? 'checked_out' : 'checked_in'} kind="attendance" />
        <span className="text-xs text-muted tabular">{formatTime(r.check_in_at)}{r.check_out_at ? ` – ${formatTime(r.check_out_at)}` : ''}</span>
      </div>
    );
  };

  const columns: DataTableColumn<StaffProfile>[] = [
    { id: 'code', header: 'Staff ID', sortable: true, sortValue: (s) => s.staff_code, cell: (s) => <span className="tabular font-medium">{s.staff_code}</span> },
    { id: 'name', header: 'Name', sortable: true, sortValue: (s) => s.full_name, cell: (s) => <div><div className="font-medium text-fg">{s.full_name}</div><div className="text-xs text-muted">{visibleStaffEmail(s.email)}</div></div> },
    { id: 'phone', header: 'Mobile', hideBelow: 'md', cell: (s) => <span className="tabular">{s.phone}</span> },
    { id: 'designation', header: 'Designation', hideBelow: 'md', cell: (s) => <Chip tone="neutral">{s.designation}</Chip> },
    { id: 'joined', header: 'Joined', hideBelow: 'lg', sortable: true, sortValue: (s) => s.joining_date, cell: (s) => <span className="tabular">{formatDate(s.joining_date)}</span> },
    {
      id: 'status', header: 'Status',
      cell: (s) => (
        <div className="flex flex-col items-start gap-1">
          <StatusChip status={s.employment_status} kind="account" />
          {s.account_status === 'invited' && <StatusChip status="invited" kind="account" label="Login not activated" />}
        </div>
      ),
    },
    {
      id: 'access', header: 'Access', hideBelow: 'xl',
      cell: (s) => {
        const health = hasHealthAccess(s);
        const granted = grantedPermissions(s);
        return (
          <div className="flex max-w-xs flex-wrap gap-1">
            {s.role === 'admin' && <Chip tone="accent">Admin</Chip>}
            {health === undefined ? null : health ? <Chip tone="warn">Health declarations</Chip> : <span className="text-xs text-muted">No health access</span>}
            {granted.map((k) => <Chip key={k} tone="neutral">{PERMISSION_LABEL[k]}</Chip>)}
            {health === undefined && granted.length === 0 && s.role !== 'admin' && <span className="text-xs text-muted">No sign-in</span>}
          </div>
        );
      },
    },
    { id: 'today', header: 'Today', hideBelow: 'lg', cell: todayCell },
    { id: 'actions', header: <span className="sr-only">Actions</span>, align: 'right', cell: actions },
  ];

  const st = settings.data;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Staff"
        description="Staff profiles, sign-in accounts and permissions"
        actions={<Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setAction({ kind: 'edit', staff: null })}>Add staff</Button>}
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <div className="text-sm font-medium text-muted">Active staff</div>
          <div className="mt-1 font-display text-3xl font-bold tabular">{staff.isPending ? '…' : counts.active}</div>
          <div className="mt-1 text-sm text-muted tabular">{staff.isPending ? '' : `${counts.present} checked in today`}</div>
          <div className="mt-3 flex flex-wrap gap-x-4">
            <Link to="/admin/attendance" className="inline-flex min-h-11 items-center text-sm font-semibold text-info-fg hover:underline">View attendance</Link>
            <Link to="/admin/payroll" className="inline-flex min-h-11 items-center text-sm font-semibold text-info-fg hover:underline">Payroll</Link>
          </div>
        </Card>
        <Card className="lg:col-span-2" as="section" aria-label="Shift settings">
          <SectionHeader as="h2" title="Shift settings" description="Used for late marks, half days and split shifts." to="/admin/settings?section=attendance" toLabel="Change in Settings" />
          {settings.isPending && <p className="text-sm text-muted">Loading…</p>}
          {settings.isError && <p className="text-sm text-danger-fg">Couldn’t load shift settings. <button type="button" className="underline" onClick={() => void settings.refetch()}>Retry</button></p>}
          {st && (
            <DescriptionList
              columns={3}
              items={[
                { label: 'Shift starts', value: <span className="tabular">{st.shift_start}</span> },
                { label: 'Late after', value: <span className="tabular">{st.late_after}</span> },
                { label: 'Half day below', value: <span className="tabular">{st.half_day_hours} hours</span> },
                {
                  label: 'Split shifts',
                  value: st.split_shifts_enabled
                    ? <span className="inline-flex items-center gap-1"><Clock aria-hidden className="size-4 text-info-fg" /> On · 2nd shift <span className="tabular">{st.second_shift_start ?? '—'}</span> (late after <span className="tabular">{st.second_shift_late_after ?? '—'}</span>)</span>
                    : 'Off — one check-in per day',
                },
                { label: 'Weekly off', value: st.weekly_off_day >= 0 ? WEEKDAYS[st.weekly_off_day] : 'None' },
              ]}
            />
          )}
        </Card>
      </div>

      <FilterBar
        search={{ value: search, onChange: setSearch, placeholder: 'Name, staff ID, mobile or designation', label: 'Search staff' }}
        activeCount={(values.q ? 1 : 0) + (values.status !== 'all' ? 1 : 0)}
        onClear={() => { set({ q: '', status: 'all' }); setSearch(''); }}
      >
        <Select aria-label="Employment status" value={values.status} onChange={(e) => set({ status: e.target.value })} className="sm:w-44"
          options={[{ value: 'all', label: 'All statuses' }, { value: 'active', label: 'Active' }, { value: 'invited', label: 'Login not activated' }, { value: 'suspended', label: 'Suspended' }, { value: 'deactivated', label: 'Deactivated' }]} />
      </FilterBar>

      <DataTable
        caption="Staff profiles"
        columns={columns}
        rows={staff.data ? rows : undefined}
        getRowId={(s) => s.id}
        loading={staff.isPending}
        error={staff.error}
        onRetry={() => void staff.refetch()}
        defaultSort={{ id: 'code', direction: 'asc' }}
        pageSize={25}
        emptyTitle={staff.data?.length ? 'No staff match these filters' : 'No staff yet'}
        emptyDescription={staff.data?.length ? 'Try clearing the filters.' : 'Add your trainers and front-desk team so they can record attendance.'}
        emptyAction={staff.data?.length ? undefined : <Button onClick={() => setAction({ kind: 'edit', staff: null })}>Add staff</Button>}
        renderMobileRow={(s) => (
          <div className="py-1">
            <ListItem
              title={s.full_name}
              subtitle={<span className="tabular">{s.staff_code} · {s.designation} · {s.phone}</span>}
              trailing={<StatusChip status={s.employment_status} kind="account" />}
            />
            {actions(s)}
          </div>
        )}
      />
      <p className="text-xs text-muted">Suspending or deactivating an account signs the person out everywhere. All changes are recorded in the audit log with your reason.</p>

      {(action?.kind === 'edit' || (creatingFromLink && !action)) && <StaffFormDialog staff={action?.kind === 'edit' ? action.staff : null} onClose={closeEdit} />}
      {action?.kind === 'password' && <ResetStaffPasswordDialog staff={action.staff} onClose={() => setAction(null)} />}
      {action?.kind === 'revoke' && <RevokeSessionsDialog staff={action.staff} onClose={() => setAction(null)} />}
      {action?.kind === 'status' && <AccountStatusDialog staff={action.staff} status={action.status} onClose={() => setAction(null)} />}
      {action?.kind === 'health' && <HealthAccessDialog staff={action.staff} onClose={() => setAction(null)} />}
      {action?.kind === 'whatsapp' && <WhatsappAccessDialog staff={action.staff} onClose={() => setAction(null)} />}
      {action?.kind === 'salary' && <SalaryDialog staff={action.staff} onClose={() => setAction(null)} />}
    </div>
  );
}
