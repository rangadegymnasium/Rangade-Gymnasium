import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Download, FileText, Lock } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/dates';
import { can } from '@/lib/permissions';
import { useAuth } from '@/app/auth-context';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import {
  Button,
  Chip,
  DataTable,
  DateInput,
  DescriptionList,
  FilterBar,
  Notice,
  PageHeader,
  PermissionDenied,
  Select,
  Sheet,
  toast,
  type DataTableColumn,
} from '@/components/ui';
import type { AuditFilters, AuditLog } from '@/types/domain';
import { ENTITY_TYPES, KNOWN_AUDIT_ACTIONS, diffBeforeAfter, displayValue, humaniseAction, otherContext } from './settings/audit-utils';

const PAGE_SIZE = 50;
const FILTER_KEYS = ['q', 'action', 'entity', 'entity_id', 'actor', 'from', 'to'] as const;

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Append-only audit history (SOP 8, PRD 6.6, DSD 11.2). Read-only: entries can't be edited or deleted. */
export default function AdminAudit() {
  const { user } = useAuth();
  const online = useOnlineStatus();
  const [params, setParams] = useSearchParams();
  const search = params.get('q') ?? '';
  const action = params.get('action') ?? 'all';
  const entity = params.get('entity') ?? params.get('entity_type') ?? 'all';
  // Deep links: ?entity=member&entity_id=<uuid> (one record's history), ?actor=<user id> (one person's actions).
  const entityId = params.get('entity_id') ?? '';
  const actor = params.get('actor') ?? params.get('actor_id') ?? 'all';
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const page = Math.max(1, Number(params.get('page') ?? '1') || 1);
  const debounced = useDebouncedValue(search.trim(), 300);
  const [selected, setSelected] = useState<AuditLog | null>(null);

  const canView = can(user?.role, 'audit:view');
  const canExport = can(user?.role, 'reports:export') && user?.permissions.export_reports !== false;

  const filters: AuditFilters = {
    search: debounced || undefined,
    action: action !== 'all' ? action : undefined,
    entity_type: entity !== 'all' ? entity : undefined,
    entity_id: entityId || undefined,
    actor_id: actor !== 'all' ? actor : undefined,
    from: from || undefined,
    to: to || undefined,
    page,
    page_size: PAGE_SIZE,
  };
  const q = useQuery({
    queryKey: ['audit', filters],
    queryFn: () => api.settings.audit(filters),
    enabled: canView,
    placeholderData: keepPreviousData,
  });

  // Actor choices: admin and staff logins (members act only on their own records).
  const staff = useQuery({ queryKey: ['staff'], queryFn: () => api.staff.list(), enabled: canView, staleTime: 5 * 60_000 });
  const actorOptions = [
    ...(user ? [{ value: user.id, label: `${user.display_name} (you)` }] : []),
    ...(staff.data ?? []).filter((s) => s.user_id && s.user_id !== user?.id).map((s) => ({ value: s.user_id, label: `${s.full_name} (${s.staff_code})` })),
  ];

  const exportMutation = useMutation({
    mutationFn: async (format: 'csv' | 'pdf') => {
      const reportFilters = { from: from || undefined, to: to || undefined, status: action !== 'all' ? action : undefined };
      if (format === 'csv') {
        const res = await api.reports.exportCsv('audit_logs', reportFilters);
        download(new Blob(['﻿', res.content], { type: 'text/csv;charset=utf-8' }), res.filename);
      } else {
        const res = await api.reports.exportPdf('audit_logs', reportFilters);
        download(res.blob, res.filename);
      }
    },
    meta: { silentError: true },
    onSuccess: () => toast.success('Audit log exported', { description: 'The export itself has been recorded in the audit log.' }),
    onError: (error) => toast.error('Export failed', { description: userMessageForError(error) }),
  });

  if (!canView) return <PermissionDenied description="Only the gym owner or an admin can view the audit log." backTo="/admin" />;

  function setParams2(patch: Record<string, string>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (!value || value === 'all') next.delete(key); else next.set(key, value);
    }
    // Normalise the alias spellings used by some deep links.
    next.delete('entity_type');
    next.delete('actor_id');
    if (!('page' in patch)) next.delete('page');
    setParams(next, { replace: true });
  }
  const setParam = (key: string, value: string) => setParams2({ [key]: value });
  const activeCount = [entity !== 'all', Boolean(entityId), actor !== 'all', Boolean(search), action !== 'all', Boolean(from), Boolean(to)].filter(Boolean).length;
  const clearAll = () => { const next = new URLSearchParams(params); [...FILTER_KEYS, 'entity_type', 'actor_id'].forEach((k) => next.delete(k)); next.delete('page'); setParams(next, { replace: true }); };

  const rows = q.data?.rows;
  const actions = [...new Set([...KNOWN_AUDIT_ACTIONS, ...(q.data?.rows ?? []).map((r) => r.action)])].sort();

  const columns: DataTableColumn<AuditLog>[] = [
    { id: 'when', header: 'When', cell: (r) => <span className="tabular whitespace-nowrap">{formatDateTime(r.created_at)}</span> },
    { id: 'actor', header: 'Actor', cell: (r) => <div><div className="font-medium text-fg">{r.actor_name ?? 'System'}</div>{r.actor_role && <div className="text-xs text-muted">{r.actor_role}</div>}</div> },
    { id: 'action', header: 'Action', cell: (r) => <div><div className="text-fg">{humaniseAction(r.action)}</div><div className="tabular text-xs text-subtle">{r.action}</div></div> },
    { id: 'entity', header: 'Record', hideBelow: 'md', cell: (r) => <div><Chip>{r.entity_type.replace(/_/g, ' ')}</Chip>{r.entity_id && <div className="tabular mt-1 text-xs text-subtle">{r.entity_id.slice(0, 8)}</div>}</div> },
    { id: 'reason', header: 'Reason', hideBelow: 'lg', cell: (r) => <span className="line-clamp-2 text-muted">{r.reason ?? '—'}</span> },
  ];

  return (
    <div>
      <PageHeader
        title="Audit log"
        description="Read-only history of sensitive actions and changes"
        actions={canExport ? <>
          <Button variant="secondary" disabled={!online || exportMutation.isPending} loading={exportMutation.isPending && exportMutation.variables === 'csv'} onClick={() => exportMutation.mutate('csv')} leftIcon={<Download aria-hidden className="size-4" />}>Export CSV</Button>
          <Button variant="secondary" disabled={!online || exportMutation.isPending} loading={exportMutation.isPending && exportMutation.variables === 'pdf'} onClick={() => exportMutation.mutate('pdf')} leftIcon={<FileText aria-hidden className="size-4" />}>Export PDF</Button>
        </> : undefined}
      />
      <Notice tone="info" icon={<Lock />} className="mb-4">Audit entries are append-only and cannot be edited or deleted. Exports use the date range and action filters and are themselves logged.</Notice>

      <FilterBar
        search={{ value: search, onChange: (v) => setParam('q', v), placeholder: 'Actor, action, record or reason', label: 'Search audit log' }}
        activeCount={activeCount}
        onClear={clearAll}
      >
        <Select aria-label="Action" className="sm:w-60" value={action} onChange={(e) => setParam('action', e.target.value)} options={[{ value: 'all', label: 'All actions' }, ...actions.map((a) => ({ value: a, label: humaniseAction(a) }))]} />
        <Select aria-label="Done by" className="sm:w-56" value={actor} onChange={(e) => setParam('actor', e.target.value)}
          options={[{ value: 'all', label: 'Anyone' }, ...actorOptions, ...(actor !== 'all' && !actorOptions.some((o) => o.value === actor) ? [{ value: actor, label: 'Selected person' }] : [])]} />
        <Select aria-label="Record type" className="sm:w-48" value={entity} onChange={(e) => setParams2({ entity: e.target.value, entity_id: '' })} options={[{ value: 'all', label: 'All record types' }, ...ENTITY_TYPES.map((t) => ({ value: t, label: t.replace(/_/g, ' ') }))]} />
        <DateInput aria-label="From date" className="sm:w-40" value={from} max={to || undefined} onChange={(e) => setParam('from', e.target.value)} />
        <DateInput aria-label="To date" className="sm:w-40" value={to} min={from || undefined} onChange={(e) => setParam('to', e.target.value)} />
      </FilterBar>

      {entityId && (
        <Notice tone="info" className="mb-3" action={<Button size="sm" variant="secondary" onClick={() => setParam('entity_id', '')}>Show all records</Button>}>
          Showing the history of one {entity !== 'all' ? entity.replace(/_/g, ' ') : 'record'} <span className="tabular">({entityId.slice(0, 8)})</span>.
        </Notice>
      )}

      <DataTable
        caption="Audit log entries"
        columns={columns}
        rows={rows}
        getRowId={(r) => r.id}
        loading={q.isPending}
        error={q.isError ? q.error : undefined}
        onRetry={() => void q.refetch()}
        emptyTitle={activeCount ? 'No entries match these filters' : 'No audit entries yet'}
        emptyDescription={activeCount ? 'Try a wider date range or clear the filters.' : undefined}
        pagination={{ page, pageSize: PAGE_SIZE, total: q.data?.total ?? 0, onPageChange: (p) => setParam('page', String(p)) }}
        onRowClick={setSelected}
        dense
      />

      <AuditDetail
        entry={selected}
        onClose={() => setSelected(null)}
        onRecordHistory={(e) => { setSelected(null); setParams2({ entity: e.entity_type, entity_id: e.entity_id ?? '', q: '', action: 'all', actor: 'all' }); }}
        onActorHistory={(e) => { setSelected(null); setParams2({ actor: e.actor_id ?? '', q: '', action: 'all', entity: 'all', entity_id: '' }); }}
      />
    </div>
  );
}

function AuditDetail({ entry, onClose, onRecordHistory, onActorHistory }: {
  entry: AuditLog | null;
  onClose: () => void;
  onRecordHistory: (entry: AuditLog) => void;
  onActorHistory: (entry: AuditLog) => void;
}) {
  const changes = entry ? diffBeforeAfter(entry.context) : null;
  const extra = entry ? otherContext(entry.context) : [];
  return (
    <Sheet open={Boolean(entry)} onOpenChange={(open) => { if (!open) onClose(); }} title="Audit entry" description={entry ? humaniseAction(entry.action) : undefined}>
      {entry && (
        <div className="space-y-5 px-5 pb-6 text-sm">
          <DescriptionList columns={2} items={[
            { label: 'When', value: <span className="tabular">{formatDateTime(entry.created_at)}</span> },
            { label: 'Actor', value: `${entry.actor_name ?? 'System'}${entry.actor_role ? ` (${entry.actor_role})` : ''}` },
            { label: 'Action', value: <span className="tabular">{entry.action}</span> },
            { label: 'Record', value: <span className="tabular break-all">{entry.entity_type}{entry.entity_id ? ` · ${entry.entity_id}` : ''}</span> },
          ]} />
          <div className="flex flex-wrap gap-2">
            {entry.entity_id && <Button size="sm" variant="secondary" onClick={() => onRecordHistory(entry)}>History of this record</Button>}
            {entry.actor_id && <Button size="sm" variant="secondary" onClick={() => onActorHistory(entry)}>All actions by {entry.actor_name ?? 'this person'}</Button>}
          </div>
          <section>
            <h3 className="mb-1 font-semibold text-fg">Reason</h3>
            <p className="text-muted">{entry.reason ?? 'No reason recorded.'}</p>
          </section>
          {changes && (
            <section>
              <h3 className="mb-2 font-semibold text-fg">Changes</h3>
              {changes.length === 0 ? <p className="text-muted">No field values changed.</p> : (
                <div className="overflow-x-auto rounded-xl border border-line">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-surface-sunken text-muted"><tr><th scope="col" className="p-2">Field</th><th scope="col" className="p-2">Before</th><th scope="col" className="p-2">After</th></tr></thead>
                    <tbody className="divide-y divide-line">
                      {changes.map((c) => (
                        <tr key={c.field}>
                          <th scope="row" className="p-2 font-medium text-fg">{c.field.replace(/_/g, ' ')}</th>
                          <td className="break-all p-2 text-danger-fg">{displayValue(c.before)}</td>
                          <td className="break-all p-2 text-positive-fg">{displayValue(c.after)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
          {extra.length > 0 && (
            <section>
              <h3 className="mb-2 font-semibold text-fg">Details</h3>
              <DescriptionList columns={1} items={extra.map(([k, v]) => ({ label: k.replace(/_/g, ' '), value: <span className="break-all">{v}</span> }))} />
            </section>
          )}
          <p className="text-xs text-muted">Passwords, tokens and health information are hidden in this view.</p>
        </div>
      )}
    </Sheet>
  );
}
