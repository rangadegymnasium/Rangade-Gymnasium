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
import { translate, useT } from '@/lib/i18n';

const REQUEST_TYPES: PrivacyRequestType[] = ['access', 'correction', 'deletion', 'consent_withdrawal', 'grievance', 'other'];
/** Request type label in the current language. */
// `other` is spelled otherRequest in the dictionary (a key named `other` would read as a plural form).
const typeKey = (type: PrivacyRequestType) => (type === 'other' ? 'otherRequest' : type);
const typeLabel = (type: PrivacyRequestType): string => translate(`adminOps.privacy.types.${typeKey(type)}`);
const typeOptions = () => REQUEST_TYPES.map((value) => ({ value, label: typeLabel(value) }));
const statusOptions = (): Array<{ value: NonNullable<PrivacyRequestFilters['status']>; label: string }> => [
  { value: 'pending', label: translate('adminOps.privacy.pendingOption') },
  { value: 'open', label: translate('status.open') },
  { value: 'in_progress', label: translate('status.in_progress') },
  { value: 'completed', label: translate('status.completed') },
  { value: 'rejected', label: translate('status.rejected') },
  { value: 'all', label: translate('adminOps.privacy.allRequests') },
];

/** What the admin should do for each request type — shown in the resolve dialog. */
const guidance = (type: PrivacyRequestType): string => translate(`adminOps.privacy.guidance.${typeKey(type)}`);

const PAGE_SIZE = 20;

export default function AdminPrivacyRequests() {
  const t = useT();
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
      header: t('adminOps.privacy.col.member'),
      sortable: true,
      sortValue: (r) => r.member_name ?? '',
      cell: (r) =>
        r.member_id ? (
          <Link to={`/admin/members/${r.member_id}`} className="font-semibold hover:underline" onClick={(e) => e.stopPropagation()}>
            {r.member_name ?? t('adminOps.privacy.member')}
            <span className="block text-xs font-normal tabular text-muted">{r.member_code}</span>
          </Link>
        ) : (
          <span className="text-muted">{t('adminOps.privacy.unknownMember')}</span>
        ),
    },
    { id: 'type', header: t('adminOps.privacy.col.request'), sortable: true, sortValue: (r) => r.request_type, cell: (r) => <Chip tone="info">{typeLabel(r.request_type)}</Chip> },
    { id: 'details', header: t('adminOps.privacy.col.details'), hideBelow: 'lg', cell: (r) => <p className="line-clamp-2 max-w-sm text-sm text-muted">{r.details}</p> },
    { id: 'submitted', header: t('adminOps.privacy.col.received'), sortable: true, sortValue: (r) => r.submitted_at, hideBelow: 'md', cell: (r) => <span className="tabular whitespace-nowrap">{formatDate(r.submitted_at)}</span> },
    {
      id: 'due',
      header: t('adminOps.privacy.col.respondBy'),
      sortable: true,
      sortValue: (r) => r.due_by,
      cell: (r) => {
        const pending = r.status === 'open' || r.status === 'in_progress';
        const overdue = pending && r.due_by.slice(0, 10) < today;
        return (
          <span className={`tabular whitespace-nowrap ${overdue ? 'font-semibold text-danger-fg' : ''}`}>
            {formatDate(r.due_by)}
            {overdue && <span className="block text-xs">{t('adminOps.privacy.pastDue')}</span>}
          </span>
        );
      },
    },
    { id: 'status', header: t('adminOps.status'), cell: (r) => <StatusChip status={r.status} kind="request" /> },
    {
      id: 'action',
      header: <span className="sr-only">{t('common.actions')}</span>,
      align: 'right',
      mobile: 'actions',
      cell: (r) =>
        r.status === 'open' || r.status === 'in_progress' ? (
          <Button size="sm" variant="secondary" onClick={(e) => { e.stopPropagation(); setResolving(r); }}>
            {t('adminOps.privacy.update')}
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setResolving(r); }}>
            {t('adminOps.privacy.view')}
          </Button>
        ),
    },
  ];

  return (
    <div>
      <PageHeader
        title={t('adminOps.privacy.title')}
        description={t('adminOps.privacy.description')}
        actions={<Button leftIcon={<Plus aria-hidden className="size-4" />} onClick={() => setCreating(true)}>{t('adminOps.privacy.logRequest')}</Button>}
      />

      {memberId && (
        <Notice tone="info" className="mb-4" action={<Button size="sm" variant="ghost" onClick={() => update('member', null)}>{t('adminOps.privacy.showAllMembers')}</Button>}>
          {t('adminOps.privacy.oneMemberOnly')}
        </Notice>
      )}

      <FilterBar
        search={{ value: search, onChange: setSearch, placeholder: t('adminOps.privacy.searchPlaceholder'), label: t('adminOps.privacy.searchLabel') }}
        activeCount={(status !== 'pending' ? 1 : 0) + (type ? 1 : 0) + (search ? 1 : 0)}
        onClear={() => {
          setSearch('');
          setParams(memberId ? { member: memberId } : {}, { replace: true });
        }}
      >
        <Select aria-label={t('adminOps.status')} value={status} onChange={(e) => update('status', e.target.value === 'pending' ? null : e.target.value)} options={statusOptions()} className="sm:w-60" />
        <Select aria-label={t('adminOps.privacy.requestType')} value={type} onChange={(e) => update('type', e.target.value || null)} placeholder={t('adminOps.privacy.allTypes')} options={typeOptions()} className="sm:w-52" />
      </FilterBar>

      <DataTable
        caption={t('adminOps.privacy.title')}
        columns={columns}
        rows={rows}
        getRowId={(r) => r.id}
        loading={requests.isPending}
        error={requests.error}
        onRetry={() => void requests.refetch()}
        pageSize={PAGE_SIZE}
        defaultSort={{ id: 'due', direction: 'asc' }}
        onRowClick={(r) => setResolving(r)}
        emptyTitle={status === 'pending' ? t('adminOps.privacy.noPending') : t('adminOps.privacy.noMatch')}
        emptyDescription={t('adminOps.privacy.emptyHint')}
        renderMobileRow={(r) => (
          <ListItem
            onClick={() => setResolving(r)}
            title={r.member_name ?? t('adminOps.privacy.member')}
            subtitle={<span className="tabular">{t('adminOps.privacy.mobileRow', { type: typeLabel(r.request_type), date: formatDate(r.due_by) })}</span>}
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
  note: z.string().trim().min(10, { error: () => translate('adminOps.privacy.noteMin') }).max(1000),
});
type ResolveValues = z.infer<typeof resolveSchema>;

function ResolveDialog({ request, onClose }: { request: PrivacyRequest | null; onClose: () => void }) {
  const t = useT();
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
      toast.success(v.status === 'in_progress' ? t('adminOps.privacy.markedInProgress') : t('adminOps.privacy.resolved'));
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
      title={request ? typeLabel(request.request_type) : ''}
      description={request ? `${request.member_name ?? t('adminOps.privacy.member')} · ${request.member_code ?? ''}` : undefined}
      footer={
        pending ? (
          <>
            <Button variant="secondary" onClick={onClose} disabled={resolve.isPending}>{t('common.cancel')}</Button>
            <Button type="submit" form="privacy-resolve" loading={resolve.isPending} loadingText={t('common.saving')}>{t('common.save')}</Button>
          </>
        ) : (
          <Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>
        )
      }
    >
      {request && (
        <div className="space-y-4 pb-2">
          <DescriptionList
            columns={2}
            items={[
              { label: t('adminOps.status'), value: <StatusChip status={request.status} kind="request" /> },
              { label: t('adminOps.privacy.source'), value: request.source === 'member_portal' ? t('adminOps.privacy.sourceMemberApp') : request.source === 'front_desk' ? t('adminOps.privacy.sourceFrontDesk') : t('adminOps.privacy.sourceAdmin') },
              { label: t('adminOps.privacy.col.received'), value: <span className="tabular">{formatDate(request.submitted_at)}</span> },
              { label: t('adminOps.privacy.col.respondBy'), value: <span className="tabular">{formatDate(request.due_by)}</span> },
            ]}
          />
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted">{t('adminOps.privacy.membersRequest')}</p>
            <p className="mt-1 whitespace-pre-wrap rounded-2xl bg-surface-sunken p-3 text-sm">{request.details}</p>
          </div>
          {request.resolution_note && (
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-muted">{[t('adminOps.privacy.resolution'), request.resolved_by_name ? t('adminOps.privacy.resolvedBy', { name: request.resolved_by_name }) : '', request.resolved_at ? t('adminOps.privacy.resolvedOn', { date: formatDate(request.resolved_at) }) : ''].filter(Boolean).join(' ')}</p>
              <p className="mt-1 whitespace-pre-wrap text-sm">{request.resolution_note}</p>
            </div>
          )}
          {pending && (
            <>
              <Notice tone="info" icon={<ShieldCheck />}>{guidance(request.request_type)}</Notice>
              {request.member_id && (
                <Link to={`/admin/members/${request.member_id}${request.request_type === 'consent_withdrawal' ? '?tab=notifications' : ''}`} className="text-sm font-semibold text-info-fg hover:underline">
                  {t('adminOps.privacy.openMember')}
                </Link>
              )}
              <form id="privacy-resolve" noValidate onSubmit={handleSubmit((v) => resolve.mutate(v))} className="space-y-3">
                <Select
                  label={t('adminOps.privacy.updateStatus')}
                  required
                  options={[
                    { value: 'in_progress', label: t('status.in_progress') },
                    { value: 'completed', label: t('status.completed') },
                    { value: 'rejected', label: t('adminOps.privacy.rejectedExplain') },
                  ]}
                  {...register('status')}
                  error={errors.status?.message}
                />
                <Textarea label={t('adminOps.privacy.note')} required rows={3} hint={t('adminOps.privacy.noteHint')} {...register('note')} error={errors.note?.message} />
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
  member_id: z.string().min(1, { error: () => translate('adminOps.privacy.chooseMember') }),
  type: z.enum(['access', 'correction', 'deletion', 'consent_withdrawal', 'grievance', 'other']),
  details: z.string().trim().min(10, { error: () => translate('adminOps.privacy.detailsMin') }).max(1000),
});
type CreateValues = z.infer<typeof createSchema>;

function CreateRequestDialog({ open, onOpenChange, defaultMemberId }: { open: boolean; onOpenChange: (open: boolean) => void; defaultMemberId?: string }) {
  const t = useT();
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
      toast.success(t('adminOps.privacy.logged'), { description: t('adminOps.privacy.loggedHint') });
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
      title={t('adminOps.privacy.logTitle')}
      description={t('adminOps.privacy.logDescription')}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={create.isPending}>{t('common.cancel')}</Button>
          <Button type="submit" form="privacy-create" loading={create.isPending} loadingText={t('common.saving')}>{t('adminOps.privacy.logButton')}</Button>
        </>
      }
    >
      <form id="privacy-create" noValidate onSubmit={handleSubmit((v) => create.mutate(v))} className="space-y-4 pb-2">
        <div>
          <p className="mb-1.5 text-sm font-medium">
            {t('adminOps.privacy.member')}<span className="ml-0.5 text-danger-fg" aria-hidden>*</span>
          </p>
          {selected && (selectedRow || selected === defaultMemberId) ? (
            <div className="flex items-center justify-between rounded-2xl border border-line px-3 py-2 text-sm">
              <span>{selectedRow ? `${selectedRow.full_name} · ${selectedRow.member_code}` : t('adminOps.privacy.selectedMember')}</span>
              <Button size="sm" variant="ghost" onClick={() => setValue('member_id', '')}>{t('adminOps.privacy.change')}</Button>
            </div>
          ) : (
            <>
              <SearchInput value={memberSearch} onChange={setMemberSearch} label={t('adminOps.privacy.searchMember')} placeholder={t('adminOps.privacy.memberSearchPlaceholder')} />
              {q.length >= 2 && (
                <ul className="mt-2 max-h-48 divide-y divide-line overflow-auto rounded-2xl border border-line">
                  {members.isPending && <li className="p-3 text-sm text-muted">{t('adminOps.searching')}</li>}
                  {members.data?.rows.map((m) => (
                    <li key={m.id}>
                      <ListItem onClick={() => setValue('member_id', m.id, { shouldValidate: true })} title={m.full_name} subtitle={<span className="tabular">{m.member_code}</span>} hideChevron />
                    </li>
                  ))}
                  {members.data && members.data.rows.length === 0 && <li className="p-3 text-sm text-muted">{t('adminOps.privacy.noMembers')}</li>}
                </ul>
              )}
            </>
          )}
          {errors.member_id && <p role="alert" className="mt-1.5 text-xs font-medium text-danger-fg">{errors.member_id.message}</p>}
        </div>
        <Select label={t('adminOps.privacy.requestType')} required options={typeOptions()} {...register('type')} error={errors.type?.message} />
        <Textarea label={t('adminOps.privacy.whatAsked')} required rows={3} {...register('details')} error={errors.details?.message} hint={t('adminOps.privacy.noHealth')} />
        {create.isError && <Notice tone="danger">{userMessageForError(create.error)}</Notice>}
      </form>
    </Dialog>
  );
}
