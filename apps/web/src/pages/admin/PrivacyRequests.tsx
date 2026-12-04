import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Plus, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { userMessageForError } from '@/lib/api/errors';
import { formatDate, gymToday } from '@/lib/dates';
import {
  Button,
  Chip,
  DataTable,
  DescriptionList,
  Dialog,
  FilterBar,
  ListItem,
  Notice,
  PageHeader,
  SearchInput,
  Select,
  StatusChip,
  Textarea,
  toast,
  type DataTableColumn,
} from '@/components/ui';
import type { PrivacyRequest, PrivacyRequestStatus, PrivacyRequestType } from '@/types/domain';
import type { PrivacyRequestFilters } from '@/lib/api/types';
import { PRIVACY_TYPE_LABEL } from './members/shared';

const TYPE_OPTIONS = (Object.keys(PRIVACY_TYPE_LABEL) as PrivacyRequestType[]).map((value) => ({ value, label: PRIVACY_TYPE_LABEL[value] }));
const STATUS_OPTIONS: Array<{ value: NonNullable<PrivacyRequestFilters['status']>; label: string }> = [
  { value: 'pending', label: 'Pending (open or in progress)' },
  { value: 'open', label: 'Open' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'completed', label: 'Completed' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'all', label: 'All requests' },
];

/** What the admin should do for each request type — shown in the resolve dialog. */
const GUIDANCE: Record<PrivacyRequestType, string> = {
  access: 'Prepare a copy of the member’s profile, membership, payment and invoice records. Share it only with the verified member.',
  correction: 'Verify the correct details with the member, then update their profile from the member record.',
  deletion: 'Delete or anonymise data that is no longer required. Financial records must be kept for the legally required period — explain this in the note.',
  consent_withdrawal: 'Switch off the relevant channels or message types in the member’s Notifications tab. Essential service messages may continue where lawful.',
  grievance: 'Record what was done to address the concern and who responded.',
  other: 'Record what was done in response.',
};

const PAGE_SIZE = 20;

export default function AdminPrivacyRequests() {
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') as PrivacyRequestFilters['status']) || 'pending';
  const type = (params.get('type') as PrivacyRequestType | null) ?? '';
  const memberId = params.get('member') ?? undefined;
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search, 200).trim().toLowerCase();
  const [resolving, setResolving] = useState<PrivacyRequest | null>(null);
  const [creating, setCreating] = useState(false);

  const requests = useQuery({
    queryKey: ['privacy-requests', { status, member_id: memberId }],
    queryFn: () => api.privacy.list({ status, member_id: memberId }),
  });

  const rows = useMemo(() => {
    let list = requests.data ?? [];
    if (type) list = list.filter((r) => r.request_type === type);
    if (term) {
      list = list.filter((r) =>
        [r.member_name, r.member_code, r.details].some((v) => v?.toLowerCase().includes(term)),
      );
    }
    return list;
  }, [requests.data, type, term]);

  function update(key: string, value: string | null) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  }

  const today = gymToday();
  const columns: DataTableColumn<PrivacyRequest>[] = [
    {
      id: 'member',
      header: 'Member',
      sortable: true,
      sortValue: (r) => r.member_name ?? '',
      cell: (r) =>
        r.member_id ? (
          <Link to={`/admin/members/${r.member_id}`} className="font-semibold hover:underline" onClick={(e) => e.stopPropagation()}>
            {r.member_name ?? 'Member'}
            <span className="block text-xs font-normal tabular text-muted">{r.member_code}</span>
          </Link>
        ) : (
          <span className="text-muted">Unknown member</span>
        ),
    },
    { id: 'type', header: 'Request', sortable: true, sortValue: (r) => r.request_type, cell: (r) => <Chip tone="info">{PRIVACY_TYPE_LABEL[r.request_type]}</Chip> },
    { id: 'details', header: 'Details', hideBelow: 'lg', cell: (r) => <p className="line-clamp-2 max-w-sm text-sm text-muted">{r.details}</p> },
    { id: 'submitted', header: 'Received', sortable: true, sortValue: (r) => r.submitted_at, hideBelow: 'md', cell: (r) => <span className="tabular whitespace-nowrap">{formatDate(r.submitted_at)}</span> },
    {
      id: 'due',
      header: 'Respond by',
      sortable: true,
      sortValue: (r) => r.due_by,
      cell: (r) => {
        const pending = r.status === 'open' || r.status === 'in_progress';
        const overdue = pending && r.due_by.slice(0, 10) < today;
        return (
          <span className={`tabular whitespace-nowrap ${overdue ? 'font-semibold text-danger-fg' : ''}`}>
            {formatDate(r.due_by)}
            {overdue && <span className="block text-xs">Past due</span>}
          </span>
        );
      },
    },
    { id: 'status', header: 'Status', cell: (r) => <StatusChip status={r.status} kind="request" /> },
    {
      id: 'action',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      mobile: 'actions',
      cell: (r) =>
        r.status === 'open' || r.status === 'in_progress' ? (
          <Button size="sm" variant="secondary" onClick={(e) => { e.stopPropagation(); setResolving(r); }}>
            Update
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setResolving(r); }}>
            View
          </Button>
        ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Privacy requests"
        description="Access, correction, deletion and consent-withdrawal requests from members. Respond within 30 days."
        actions={<Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setCreating(true)}>Log a request</Button>}
      />

      {memberId && (
        <Notice tone="info" className="mb-4" action={<Button size="sm" variant="ghost" onClick={() => update('member', null)}>Show all members</Button>}>
          Showing requests for one member only.
        </Notice>
      )}

      <FilterBar
        search={{ value: search, onChange: setSearch, placeholder: 'Member, ID or details', label: 'Search privacy requests' }}
        activeCount={(status !== 'pending' ? 1 : 0) + (type ? 1 : 0) + (search ? 1 : 0)}
        onClear={() => {
          setSearch('');
          setParams(memberId ? { member: memberId } : {}, { replace: true });
        }}
      >
        <Select aria-label="Status" value={status} onChange={(e) => update('status', e.target.value === 'pending' ? null : e.target.value)} options={STATUS_OPTIONS} className="sm:w-60" />
        <Select aria-label="Request type" value={type} onChange={(e) => update('type', e.target.value || null)} placeholder="All types" options={TYPE_OPTIONS} className="sm:w-52" />
      </FilterBar>

      <DataTable
        caption="Privacy requests"
        columns={columns}
        rows={rows}
        getRowId={(r) => r.id}
        loading={requests.isPending}
        error={requests.error}
        onRetry={() => void requests.refetch()}
        pageSize={PAGE_SIZE}
        defaultSort={{ id: 'due', direction: 'asc' }}
        onRowClick={(r) => setResolving(r)}
        emptyTitle={status === 'pending' ? 'No pending privacy requests' : 'No requests match these filters'}
        emptyDescription="Requests submitted from the member app or logged at the front desk appear here."
        renderMobileRow={(r) => (
          <ListItem
            onClick={() => setResolving(r)}
            title={r.member_name ?? 'Member'}
            subtitle={<span className="tabular">{PRIVACY_TYPE_LABEL[r.request_type]} · respond by {formatDate(r.due_by)}</span>}
            trailing={<StatusChip status={r.status} kind="request" />}
          />
        )}
      />

      <ResolveDialog request={resolving} onClose={() => setResolving(null)} />
      <CreateRequestDialog open={creating} onOpenChange={setCreating} defaultMemberId={memberId} />
    </div>
  );
}

/* ------------------------------------------------------------------ */

const resolveSchema = z.object({
  status: z.enum(['in_progress', 'completed', 'rejected']),
  note: z.string().trim().min(10, 'Describe what was done (at least 10 characters)').max(1000),
});
type ResolveValues = z.infer<typeof resolveSchema>;

function ResolveDialog({ request, onClose }: { request: PrivacyRequest | null; onClose: () => void }) {
  const qc = useQueryClient();
  const pending = request?.status === 'open' || request?.status === 'in_progress';
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<ResolveValues>({ resolver: zodResolver(resolveSchema), defaultValues: { status: 'completed', note: '' } });

  const resolve = useMutation({
    meta: { silentError: true },
    mutationFn: (v: ResolveValues) => api.privacy.resolve(request!.id, v.status as Exclude<PrivacyRequestStatus, 'open'>, v.note),
    onSuccess: (_r, v) => {
      void qc.invalidateQueries({ queryKey: ['privacy-requests'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(v.status === 'in_progress' ? 'Request marked in progress' : 'Request resolved');
      reset();
      onClose();
    },
  });

  return (
    <Dialog
      open={Boolean(request)}
      onOpenChange={(open) => {
        if (!open) {
          reset();
          resolve.reset();
          onClose();
        }
      }}
      dismissible={!resolve.isPending}
      size="md"
      title={request ? PRIVACY_TYPE_LABEL[request.request_type] : ''}
      description={request ? `${request.member_name ?? 'Member'} · ${request.member_code ?? ''}` : undefined}
      footer={
        pending ? (
          <>
            <Button variant="secondary" onClick={onClose} disabled={resolve.isPending}>Cancel</Button>
            <Button type="submit" form="privacy-resolve" loading={resolve.isPending} loadingText="Saving…">Save</Button>
          </>
        ) : (
          <Button variant="secondary" onClick={onClose}>Close</Button>
        )
      }
    >
      {request && (
        <div className="space-y-4 pb-2">
          <DescriptionList
            columns={2}
            items={[
              { label: 'Status', value: <StatusChip status={request.status} kind="request" /> },
              { label: 'Source', value: request.source === 'member_portal' ? 'Member app' : request.source === 'front_desk' ? 'Front desk' : 'Admin' },
              { label: 'Received', value: <span className="tabular">{formatDate(request.submitted_at)}</span> },
              { label: 'Respond by', value: <span className="tabular">{formatDate(request.due_by)}</span> },
            ]}
          />
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted">Member’s request</p>
            <p className="mt-1 whitespace-pre-wrap rounded-xl bg-surface-sunken p-3 text-sm">{request.details}</p>
          </div>
          {request.resolution_note && (
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-muted">Resolution {request.resolved_by_name ? `by ${request.resolved_by_name}` : ''} {request.resolved_at ? `on ${formatDate(request.resolved_at)}` : ''}</p>
              <p className="mt-1 whitespace-pre-wrap text-sm">{request.resolution_note}</p>
            </div>
          )}
          {pending && (
            <>
              <Notice tone="info" icon={<ShieldCheck />}>{GUIDANCE[request.request_type]}</Notice>
              {request.member_id && (
                <Link to={`/admin/members/${request.member_id}${request.request_type === 'consent_withdrawal' ? '?tab=notifications' : ''}`} className="text-sm font-semibold text-info-fg hover:underline">
                  Open member record
                </Link>
              )}
              <form id="privacy-resolve" noValidate onSubmit={handleSubmit((v) => resolve.mutate(v))} className="space-y-3">
                <Select
                  label="Update status"
                  required
                  options={[
                    { value: 'in_progress', label: 'In progress' },
                    { value: 'completed', label: 'Completed' },
                    { value: 'rejected', label: 'Rejected (explain why)' },
                  ]}
                  {...register('status')}
                  error={errors.status?.message}
                />
                <Textarea label="Note" required rows={3} hint="Saved to the audit log and visible to the member where applicable." {...register('note')} error={errors.note?.message} />
              </form>
              {resolve.isError && <Notice tone="danger">{userMessageForError(resolve.error)}</Notice>}
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */

const createSchema = z.object({
  member_id: z.string().min(1, 'Choose the member'),
  type: z.enum(['access', 'correction', 'deletion', 'consent_withdrawal', 'grievance', 'other']),
  details: z.string().trim().min(10, 'Describe the request (at least 10 characters)').max(1000),
});
type CreateValues = z.infer<typeof createSchema>;

function CreateRequestDialog({ open, onOpenChange, defaultMemberId }: { open: boolean; onOpenChange: (open: boolean) => void; defaultMemberId?: string }) {
  const qc = useQueryClient();
  const [memberSearch, setMemberSearch] = useState('');
  const q = useDebouncedValue(memberSearch, 300).trim();
  const members = useQuery({
    queryKey: ['members', { search: q, page_size: 8, picker: true }],
    queryFn: () => api.members.list({ search: q, page_size: 8, status: 'all' }),
    enabled: open && q.length >= 2,
  });
  const {
    register,
    handleSubmit,
    setValue,
    watch,
    reset,
    formState: { errors },
  } = useForm<CreateValues>({ resolver: zodResolver(createSchema), defaultValues: { member_id: defaultMemberId ?? '', type: 'correction', details: '' } });
  const selected = watch('member_id');

  const create = useMutation({
    meta: { silentError: true },
    mutationFn: (v: CreateValues) => api.privacy.create(v.member_id, v.type, v.details),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['privacy-requests'] });
      // The dashboard counts open requests and logging one also creates a follow-up task.
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      toast.success('Privacy request logged', { description: 'The 30-day response period has started.' });
      reset();
      setMemberSearch('');
      onOpenChange(false);
    },
  });

  const selectedRow = members.data?.rows.find((m) => m.id === selected);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      dismissible={!create.isPending}
      title="Log a privacy request"
      description="Record a request a member made in person or by phone."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={create.isPending}>Cancel</Button>
          <Button type="submit" form="privacy-create" loading={create.isPending} loadingText="Saving…">Log request</Button>
        </>
      }
    >
      <form id="privacy-create" noValidate onSubmit={handleSubmit((v) => create.mutate(v))} className="space-y-4 pb-2">
        <div>
          <p className="mb-1.5 text-sm font-medium">
            Member<span className="ml-0.5 text-danger-fg" aria-hidden>*</span>
          </p>
          {selected && (selectedRow || selected === defaultMemberId) ? (
            <div className="flex items-center justify-between rounded-xl border border-line px-3 py-2 text-sm">
              <span>{selectedRow ? `${selectedRow.full_name} · ${selectedRow.member_code}` : 'Selected member'}</span>
              <Button size="sm" variant="ghost" onClick={() => setValue('member_id', '')}>Change</Button>
            </div>
          ) : (
            <>
              <SearchInput value={memberSearch} onChange={setMemberSearch} label="Search member" placeholder="Name, mobile or member ID" />
              {q.length >= 2 && (
                <ul className="mt-2 max-h-48 divide-y divide-line overflow-auto rounded-xl border border-line">
                  {members.isPending && <li className="p-3 text-sm text-muted">Searching…</li>}
                  {members.data?.rows.map((m) => (
                    <li key={m.id}>
                      <ListItem onClick={() => setValue('member_id', m.id, { shouldValidate: true })} title={m.full_name} subtitle={<span className="tabular">{m.member_code}</span>} hideChevron />
                    </li>
                  ))}
                  {members.data && members.data.rows.length === 0 && <li className="p-3 text-sm text-muted">No members found.</li>}
                </ul>
              )}
            </>
          )}
          {errors.member_id && <p role="alert" className="mt-1.5 text-xs font-medium text-danger-fg">{errors.member_id.message}</p>}
        </div>
        <Select label="Request type" required options={TYPE_OPTIONS} {...register('type')} error={errors.type?.message} />
        <Textarea label="What the member asked for" required rows={3} {...register('details')} error={errors.details?.message} hint="Do not record health details here." />
        {create.isError && <Notice tone="danger">{userMessageForError(create.error)}</Notice>}
      </form>
    </Dialog>
  );
}
