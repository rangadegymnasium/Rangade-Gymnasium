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
import { T, useT } from '@/lib/i18n';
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
  const t = useT();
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
    ...(user ? [{ value: user.id, label: t('adminOps.audit.you', { name: user.display_name }) }] : []),
    ...(staff.data ?? []).filter((s) => s.user_id && s.user_id !== user?.id).map((s) => ({ value: s.user_id, label: `${s.full_name} (${s.staff_code})` })),
  ];

  const exportMutation = useMutation({
    mutationFn: async (format: 'csv' | 'pdf') => {
      const reportFilters = {
        from: from || undefined,
        to: to || undefined,
        status: action !== 'all' ? action : undefined,
        search: search || undefined,
        entity_type: entity !== 'all' ? entity : undefined,
        actor_user_id: actor !== 'all' ? actor : undefined,
      };
      if (format === 'csv') {
        const res = await api.reports.exportCsv('audit_logs', reportFilters);
        const content = res.content.startsWith('\ufeff') ? res.content : `\ufeff${res.content}`;
        download(new Blob([content], { type: 'text/csv;charset=utf-8' }), res.filename);
      } else {
        const res = await api.reports.exportPdf('audit_logs', reportFilters);
        download(res.blob, res.filename);
      }
    },
    meta: { silentError: true },
    onSuccess: () => toast.success(t('adminOps.audit.exported'), { description: t('adminOps.audit.exportedHint') }),
    onError: (error) => toast.error(t('adminOps.exportFailed'), { description: userMessageForError(error) }),
  });

  if (!canView) return <PermissionDenied description={t('adminOps.audit.denied')} backTo="/admin" />;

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
    { id: 'when', header: t('adminOps.audit.col.when'), cell: (r) => <span className="tabular whitespace-nowrap">{formatDateTime(r.created_at)}</span> },
    { id: 'actor', header: t('adminOps.audit.col.actor'), cell: (r) => <div><div className="font-medium text-fg">{r.actor_name ?? t('adminOps.audit.system')}</div>{r.actor_role && <div className="text-xs text-muted">{r.actor_role}</div>}</div> },
    { id: 'action', header: t('adminOps.audit.col.action'), cell: (r) => <div><div className="text-fg">{humaniseAction(r.action)}</div><div className="tabular text-xs text-muted">{r.action}</div></div> },
    { id: 'entity', header: t('adminOps.audit.col.record'), hideBelow: 'md', cell: (r) => <div><Chip>{r.entity_type.replace(/_/g, ' ')}</Chip>{r.entity_id && <div className="tabular mt-1 text-xs text-muted">{r.entity_id.slice(0, 8)}</div>}</div> },
    { id: 'reason', header: t('adminOps.audit.col.reason'), hideBelow: 'lg', cell: (r) => <span className="line-clamp-2 text-muted">{r.reason ?? '—'}</span> },
  ];

  return (
    <div>
      <PageHeader
        title={t('adminOps.audit.title')}
        description={t('adminOps.audit.description')}
        actions={canExport ? <>
          <Button variant="secondary" disabled={!online || exportMutation.isPending} loading={exportMutation.isPending && exportMutation.variables === 'csv'} onClick={() => exportMutation.mutate('csv')} leftIcon={<Download aria-hidden className="size-4" />}>{t('adminOps.exportCsv')}</Button>
          <Button variant="secondary" disabled={!online || exportMutation.isPending} loading={exportMutation.isPending && exportMutation.variables === 'pdf'} onClick={() => exportMutation.mutate('pdf')} leftIcon={<FileText aria-hidden className="size-4" />}>{t('adminOps.exportPdf')}</Button>
        </> : undefined}
      />
      <Notice tone="info" icon={<Lock />} className="mb-4">{t('adminOps.audit.notice')}</Notice>

      <FilterBar
        search={{ value: search, onChange: (v) => setParam('q', v), placeholder: t('adminOps.audit.searchPlaceholder'), label: t('adminOps.audit.searchLabel') }}
        activeCount={activeCount}
        onClear={clearAll}
      >
        <Select aria-label={t('adminOps.audit.action')} className="sm:w-60" value={action} onChange={(e) => setParam('action', e.target.value)} options={[{ value: 'all', label: t('adminOps.audit.allActions') }, ...actions.map((a) => ({ value: a, label: humaniseAction(a) }))]} />
        <Select aria-label={t('adminOps.audit.doneBy')} className="sm:w-56" value={actor} onChange={(e) => setParam('actor', e.target.value)}
          options={[{ value: 'all', label: t('adminOps.audit.anyone') }, ...actorOptions, ...(actor !== 'all' && !actorOptions.some((o) => o.value === actor) ? [{ value: actor, label: t('adminOps.audit.selectedPerson') }] : [])]} />
        <Select aria-label={t('adminOps.audit.recordType')} className="sm:w-48" value={entity} onChange={(e) => setParams2({ entity: e.target.value, entity_id: '' })} options={[{ value: 'all', label: t('adminOps.audit.allRecordTypes') }, ...ENTITY_TYPES.map((type) => ({ value: type, label: type.replace(/_/g, ' ') }))]} />
        <DateInput aria-label={t('adminOps.audit.fromDate')} className="sm:w-40" value={from} max={to || undefined} onChange={(e) => setParam('from', e.target.value)} />
        <DateInput aria-label={t('adminOps.audit.toDate')} className="sm:w-40" value={to} min={from || undefined} onChange={(e) => setParam('to', e.target.value)} />
      </FilterBar>

      {entityId && (
        <Notice tone="info" className="mb-3" action={<Button size="sm" variant="secondary" onClick={() => setParam('entity_id', '')}>{t('adminOps.audit.showAllRecords')}</Button>}>
          <T k="adminOps.audit.historyOfOne" values={{ type: entity !== 'all' ? entity.replace(/_/g, ' ') : t('adminOps.audit.oneRecord'), id: <span className="tabular">({entityId.slice(0, 8)})</span> }} />
        </Notice>
      )}

      <DataTable
        caption={t('adminOps.audit.caption')}
        columns={columns}
        rows={rows}
        getRowId={(r) => r.id}
        loading={q.isPending}
        error={q.isError ? q.error : undefined}
        onRetry={() => void q.refetch()}
        emptyTitle={activeCount ? t('adminOps.noFilterMatch') : t('adminOps.audit.noEntries')}
        emptyDescription={activeCount ? t('adminOps.tryWider') : undefined}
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
  const t = useT();
  const changes = entry ? diffBeforeAfter(entry.context) : null;
  const extra = entry ? otherContext(entry.context) : [];
  return (
    <Sheet open={Boolean(entry)} onOpenChange={(open) => { if (!open) onClose(); }} title={t('adminOps.audit.entry')} description={entry ? humaniseAction(entry.action) : undefined}>
      {entry && (
        <div className="space-y-5 px-5 pb-6 text-sm">
          <DescriptionList columns={2} items={[
            { label: t('adminOps.audit.col.when'), value: <span className="tabular">{formatDateTime(entry.created_at)}</span> },
            { label: t('adminOps.audit.col.actor'), value: `${entry.actor_name ?? t('adminOps.audit.system')}${entry.actor_role ? ` (${entry.actor_role})` : ''}` },
            { label: t('adminOps.audit.col.action'), value: <span className="tabular">{entry.action}</span> },
            { label: t('adminOps.audit.col.record'), value: <span className="tabular break-all">{entry.entity_type}{entry.entity_id ? ` · ${entry.entity_id}` : ''}</span> },
          ]} />
          <div className="flex flex-wrap gap-2">
            {entry.entity_id && <Button size="sm" variant="secondary" onClick={() => onRecordHistory(entry)}>{t('adminOps.audit.recordHistory')}</Button>}
            {entry.actor_id && <Button size="sm" variant="secondary" onClick={() => onActorHistory(entry)}>{t('adminOps.audit.actionsBy', { name: entry.actor_name ?? t('adminOps.audit.thisPerson') })}</Button>}
          </div>
          <section>
            <h3 className="mb-1 font-semibold text-fg">{t('adminOps.audit.col.reason')}</h3>
            <p className="text-muted">{entry.reason ?? t('adminOps.audit.noReason')}</p>
          </section>
          {changes && (
            <section>
              <h3 className="mb-2 font-semibold text-fg">{t('adminOps.audit.changes')}</h3>
              {changes.length === 0 ? <p className="text-muted">{t('adminOps.audit.noChanges')}</p> : (
                <div className="overflow-x-auto rounded-2xl border border-line">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-surface-sunken text-muted"><tr><th scope="col" className="p-2">{t('adminOps.audit.field')}</th><th scope="col" className="p-2">{t('adminOps.audit.before')}</th><th scope="col" className="p-2">{t('adminOps.audit.after')}</th></tr></thead>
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
              <h3 className="mb-2 font-semibold text-fg">{t('adminOps.audit.details')}</h3>
              <DescriptionList columns={1} items={extra.map(([k, v]) => ({ label: k.replace(/_/g, ' '), value: <span className="break-all">{v}</span> }))} />
            </section>
          )}
          <p className="text-xs text-muted">{t('adminOps.audit.hiddenNote')}</p>
        </div>
      )}
    </Sheet>
  );
}
