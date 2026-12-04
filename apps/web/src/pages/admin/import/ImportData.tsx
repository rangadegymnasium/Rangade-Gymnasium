import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileUp, RotateCcw, Upload } from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { api } from '@/lib/api/client';
import { isApiError, userMessageForError } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/dates';
import {
  IMPORT_COLUMNS,
  IMPORT_KIND_HELP,
  IMPORT_KIND_LABEL,
  IMPORT_MAX_FILE_BYTES,
  IMPORT_ORDER,
  buildErrorReport,
  buildImportTemplate,
  canImportData,
  chunkRows,
  decodeImportBytes,
  downloadTextFile,
  findFileDuplicates,
  mergeFileProblems,
  parseImportCsv,
  summariseResults,
} from '@/lib/imports/csv';
import {
  Button,
  Card,
  Chip,
  ConfirmDialog,
  DataTable,
  Input,
  Notice,
  PageHeader,
  PermissionDenied,
  ProgressBar,
  SectionHeader,
  StatusChip,
  cn,
  toast,
  type DataTableColumn,
} from '@/components/ui';
import type { ImportBatch, ImportKind, ImportRow, ImportRowResult } from '@/types/imports';

type Filter = 'all' | 'errors' | 'warnings' | 'ready' | 'skip';

interface DryRun {
  kind: ImportKind;
  fileName: string;
  rows: ImportRow[];
  results: ImportRowResult[];
  fileWarnings: string[];
}

interface Progress {
  label: string;
  done: number;
  total: number;
}

const KIND_KEY_COLUMNS: Record<ImportKind, string[]> = {
  members: ['full_name', 'phone', 'member_code'],
  memberships: ['member_code', 'phone', 'plan', 'start_date', 'end_date'],
  invoices: ['invoice_no', 'invoice_date', 'member_code', 'phone', 'total'],
  payments: ['member_code', 'phone', 'invoice_no', 'payment_date', 'amount', 'mode'],
};

export default function ImportData() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const allowed = canImportData(user);
  const [kind, setKind] = useState<ImportKind>('members');
  const [fileErrors, setFileErrors] = useState<string[]>([]);
  const [dryRun, setDryRun] = useState<DryRun | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [progress, setProgress] = useState<Progress | null>(null);
  const [label, setLabel] = useState('');
  const [undoTarget, setUndoTarget] = useState<ImportBatch | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const batches = useQuery({ queryKey: ['import-batches'], queryFn: () => api.imports.batches(), enabled: allowed });

  const undo = useMutation({
    meta: { silentError: true },
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.imports.undo(id, reason),
    onSuccess: () => invalidateAll(),
  });

  function invalidateAll() {
    void qc.invalidateQueries({ queryKey: ['import-batches'] });
    void qc.invalidateQueries({ queryKey: ['members'] });
    void qc.invalidateQueries({ queryKey: ['member'] });
    void qc.invalidateQueries({ queryKey: ['memberships'] });
    void qc.invalidateQueries({ queryKey: ['invoices'] });
    void qc.invalidateQueries({ queryKey: ['payments'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  }

  const summary = useMemo(() => (dryRun ? summariseResults(dryRun.results) : null), [dryRun]);

  if (!allowed) return <PermissionDenied backTo="/admin" backLabel="Back to dashboard" />;

  function chooseKind(next: ImportKind) {
    if (busy) return;
    setKind(next);
    setDryRun(null);
    setFileErrors([]);
  }

  async function handleFile(file: File | undefined) {
    if (!file || busy) return;
    setDryRun(null);
    setFileErrors([]);
    setFilter('all');
    if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') {
      setFileErrors(['Upload a .csv file. In Excel use File → Save As → “CSV UTF-8”.']);
      return;
    }
    if (file.size > IMPORT_MAX_FILE_BYTES) {
      setFileErrors([`The file is larger than ${Math.round(IMPORT_MAX_FILE_BYTES / 1024 / 1024)} MB. Split it into smaller files.`]);
      return;
    }
    setBusy(true);
    try {
      const { text, warning } = decodeImportBytes(await file.arrayBuffer());
      const parsed = parseImportCsv(kind, text);
      if (parsed.fileErrors.length > 0) {
        setFileErrors(parsed.fileErrors);
        return;
      }
      const chunks = chunkRows(parsed.rows);
      const results: ImportRowResult[] = [];
      setProgress({ label: 'Checking rows', done: 0, total: parsed.rows.length });
      for (const chunk of chunks) {
        results.push(...(await api.imports.validate(kind, chunk)));
        setProgress({ label: 'Checking rows', done: results.length, total: parsed.rows.length });
      }
      const merged = mergeFileProblems(results, findFileDuplicates(kind, parsed.rows));
      setDryRun({ kind, fileName: file.name, rows: parsed.rows, results: merged, fileWarnings: warning ? [warning, ...parsed.fileWarnings] : parsed.fileWarnings });
      setLabel(file.name.replace(/\.csv$/i, ''));
      const s = summariseResults(merged);
      if (s.errors > 0) setFilter('errors');
    } catch (error) {
      toast.error('Couldn’t check the file', { description: userMessageForError(error) });
    } finally {
      setBusy(false);
      setProgress(null);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function commitAll() {
    if (!dryRun || !summary || summary.errors > 0 || busy) return;
    const toSend = dryRun.rows.filter((row) => dryRun.results.find((r) => r.row === row.row)?.action !== 'skip');
    if (toSend.length === 0) {
      toast.info('Nothing to import', { description: 'Every row is already in the app.' });
      return;
    }
    const chunks = chunkRows(toSend);
    const base = label.trim() || dryRun.fileName;
    let inserted = 0;
    let skipped = 0;
    let committedChunks = 0;
    setBusy(true);
    setProgress({ label: 'Importing', done: 0, total: toSend.length });
    try {
      for (const [index, chunk] of chunks.entries()) {
        const partLabel = chunks.length > 1 ? `${base} (part ${index + 1} of ${chunks.length})` : base;
        const result = await api.imports.commit(dryRun.kind, chunk, partLabel.slice(0, 120));
        inserted += result.inserted;
        skipped += result.skipped;
        committedChunks += 1;
        setProgress({ label: 'Importing', done: chunks.slice(0, index + 1).reduce((n, c) => n + c.length, 0), total: toSend.length });
      }
      toast.success(`${IMPORT_KIND_LABEL[dryRun.kind]} imported`, {
        description: `${inserted} added${skipped + (summary.skip ?? 0) > 0 ? `, ${skipped + summary.skip} already in the app` : ''}.`,
      });
      setDryRun(null);
      const nextKind = IMPORT_ORDER[IMPORT_ORDER.indexOf(dryRun.kind) + 1];
      if (nextKind) setKind(nextKind);
    } catch (error) {
      const failedRows = isApiError(error) && Array.isArray(error.details) ? (error.details as ImportRowResult[]) : [];
      if (failedRows.length > 0) {
        setDryRun({ ...dryRun, results: mergeFileProblems(dryRun.results.map((r) => failedRows.find((f) => f.row === r.row) ?? r), new Map()) });
        setFilter('errors');
      }
      toast.error(committedChunks > 0 ? `Stopped after ${committedChunks} of ${chunks.length} parts` : 'Nothing was imported', {
        description: `${userMessageForError(error)}${committedChunks > 0 ? ' Earlier parts were saved as separate batches and can be undone below.' : ''}`,
      });
    } finally {
      setBusy(false);
      setProgress(null);
      invalidateAll();
    }
  }

  const visibleResults = (dryRun?.results ?? []).filter((r) => {
    if (filter === 'errors') return !r.ok;
    if (filter === 'warnings') return r.warnings.length > 0;
    if (filter === 'ready') return r.ok && r.action !== 'skip';
    if (filter === 'skip') return r.ok && r.action === 'skip';
    return true;
  });
  const rowByNumber = new Map((dryRun?.rows ?? []).map((row) => [row.row, row]));

  const resultColumns: DataTableColumn<ImportRowResult>[] = [
    { id: 'row', header: 'Row', numeric: true, width: '4rem', cell: (r) => r.row },
    {
      id: 'status',
      header: 'Result',
      cell: (r) => (
        <StatusChip
          status={!r.ok ? 'failed' : r.action === 'skip' ? 'skipped' : 'approved'}
          kind="generic"
          label={!r.ok ? 'Error' : r.action === 'skip' ? 'Skip' : 'Ready'}
        />
      ),
    },
    {
      id: 'data',
      header: 'Data',
      cell: (r) => {
        const row = rowByNumber.get(r.row);
        const keys = KIND_KEY_COLUMNS[dryRun?.kind ?? kind];
        return (
          <span className="text-sm">
            {keys.map((key) => (row?.[key] ? <span key={key} className="mr-2 inline-block"><span className="text-muted">{key}:</span> <span className="tabular">{String(row[key])}</span></span> : null))}
          </span>
        );
      },
    },
    {
      id: 'messages',
      header: 'Errors and warnings',
      cell: (r) => (
        <ul className="space-y-0.5 text-sm">
          {r.errors.map((message) => <li key={`e-${message}`} className="text-danger-fg">{message}</li>)}
          {r.warnings.map((message) => <li key={`w-${message}`} className="text-warn-fg">{message}</li>)}
          {r.errors.length === 0 && r.warnings.length === 0 && <li className="text-muted">OK</li>}
        </ul>
      ),
    },
  ];

  const batchColumns: DataTableColumn<ImportBatch>[] = [
    { id: 'when', header: 'Imported', cell: (b) => <span className="tabular">{formatDateTime(b.created_at)}</span> },
    { id: 'kind', header: 'Type', cell: (b) => <Chip tone="info">{IMPORT_KIND_LABEL[b.kind]}</Chip> },
    { id: 'label', header: 'File / label', cell: (b) => <span className="font-medium">{b.label}</span> },
    { id: 'counts', header: 'Added / skipped', numeric: true, cell: (b) => `${b.inserted} / ${b.skipped}` },
    { id: 'by', header: 'By', hideBelow: 'md', cell: (b) => b.created_by_name ?? '—' },
    {
      id: 'state',
      header: 'Status',
      cell: (b) => b.undone_at
        ? <span className="text-sm"><StatusChip status="cancelled" kind="generic" label="Undone" /><span className="mt-1 block text-xs text-muted">{b.undo_reason}</span></span>
        : <StatusChip status="completed" kind="generic" label="Imported" />,
    },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      cell: (b) => b.undone_at ? null : (
        <div className="flex flex-col items-end gap-1">
          <Button size="sm" variant="outline" leftIcon={<RotateCcw aria-hidden className="size-4" />} disabled={!b.can_undo || busy} onClick={() => setUndoTarget(b)} aria-label={`Undo import ${b.label}`}>
            Undo
          </Button>
          {!b.can_undo && b.undo_blocker && <span className="max-w-56 text-right text-xs text-muted">{b.undo_blocker}</span>}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Import existing data"
        description="Bring members, memberships, invoices and payments from your old register. Every import is checked first, saved as a batch and can be undone."
      />

      <Notice tone="info" title="Recommended order">
        Import in this order: <strong>1. Members → 2. Memberships → 3. Invoices → 4. Payments</strong>. Each step needs the
        previous one (payments are recorded against an imported invoice). Imported invoices keep their original numbers;
        nothing is sent to members, and past membership dates never trigger reminders.
      </Notice>

      <Card as="section" aria-labelledby="import-step-1">
        <h2 id="import-step-1" className="mb-3 font-display text-lg font-semibold">1. What are you importing?</h2>
        <div role="radiogroup" aria-label="Import type" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {IMPORT_ORDER.map((option, index) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={kind === option}
              disabled={busy}
              onClick={() => chooseKind(option)}
              className={cn(
                'focus-ring rounded-xl border p-3 text-left transition-colors',
                kind === option ? 'border-brand bg-brand/10' : 'border-line hover:bg-surface-raised',
              )}
            >
              <span className="block font-semibold">{index + 1}. {IMPORT_KIND_LABEL[option]}</span>
              <span className="mt-1 block text-xs text-muted">{IMPORT_KIND_HELP[option]}</span>
            </button>
          ))}
        </div>
      </Card>

      <Card as="section" aria-labelledby="import-step-2">
        <h2 id="import-step-2" className="mb-1 font-display text-lg font-semibold">2. Fill in the template</h2>
        <p className="mb-3 text-sm text-muted">
          Dates as dd/mm/yyyy or yyyy-mm-dd. Amounts in rupees (₹ and commas are fine). Required columns:{' '}
          {IMPORT_COLUMNS[kind].filter((c) => c.required).map((c) => c.key).join(', ')}
          {kind !== 'members' && ', and member_code or phone'}.
        </p>
        <Button variant="secondary" leftIcon={<Download aria-hidden className="size-4" />} onClick={() => downloadTextFile(`rangade-${kind}-template.csv`, buildImportTemplate(kind))}>
          Download {IMPORT_KIND_LABEL[kind].toLowerCase()} template
        </Button>
        <details className="mt-3 text-sm">
          <summary className="flex min-h-11 cursor-pointer items-center font-medium">Column guide</summary>
          <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-[12rem_1fr]">
            {IMPORT_COLUMNS[kind].map((column) => (
              <div key={column.key} className="contents">
                <dt className="tabular font-medium">{column.key}{column.required && <span className="text-danger-fg"> *</span>}</dt>
                <dd className="text-muted">{column.label}{column.help ? ` — ${column.help}` : ''}</dd>
              </div>
            ))}
          </dl>
        </details>
      </Card>

      <Card as="section" aria-labelledby="import-step-3">
        <h2 id="import-step-3" className="mb-1 font-display text-lg font-semibold">3. Upload and check</h2>
        <p className="mb-3 text-sm text-muted">Nothing is saved at this step. Up to {Math.round(IMPORT_MAX_FILE_BYTES / 1024 / 1024)} MB, CSV (UTF-8).</p>
        <input
          ref={fileInput}
          id="import-file"
          type="file"
          aria-label={`${IMPORT_KIND_LABEL[kind]} CSV file`}
          tabIndex={-1}
          accept=".csv,text/csv"
          className="sr-only"
          onChange={(event) => void handleFile(event.target.files?.[0])}
        />
        <Button leftIcon={<FileUp aria-hidden className="size-4" />} loading={busy && !dryRun} loadingText="Checking…" disabled={busy} onClick={() => fileInput.current?.click()}>
          {dryRun ? 'Upload fixed file' : `Upload ${IMPORT_KIND_LABEL[kind].toLowerCase()} CSV`}
        </Button>
        {progress && (
          <ProgressBar className="mt-4" value={progress.done} max={progress.total} label={progress.label} showLabel valueText={`${progress.done} of ${progress.total} rows`} />
        )}
        {fileErrors.length > 0 && (
          <Notice tone="danger" className="mt-4" title="The file can’t be imported">
            <ul className="list-disc pl-5">{fileErrors.map((message) => <li key={message}>{message}</li>)}</ul>
          </Notice>
        )}
      </Card>

      {dryRun && summary && (
        <Card as="section" aria-labelledby="import-step-4">
          <SectionHeader
            title={`4. Review ${dryRun.fileName}`}
            description={`${summary.total} rows: ${summary.ready} ready, ${summary.skip} already in the app, ${summary.errors} with errors.`}
            action={summary.errors > 0 ? (
              <Button size="sm" variant="secondary" leftIcon={<Download aria-hidden className="size-4" />} onClick={() => downloadTextFile(`${dryRun.kind}-rows-with-errors.csv`, buildErrorReport(dryRun.kind, dryRun.rows, dryRun.results))}>
                Download rows with errors
              </Button>
            ) : undefined}
          />
          {dryRun.fileWarnings.map((message) => <Notice key={message} tone="warn" className="mb-3">{message}</Notice>)}
          {summary.errors > 0 && (
            <Notice tone="danger" className="mb-3" title="Fix the errors and upload again">
              Nothing is imported while any row has an error. Correct the rows in your spreadsheet (or download the rows with errors), then use “Upload fixed file”.
            </Notice>
          )}
          <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Filter rows">
            {([['all', `All (${summary.total})`], ['errors', `Errors (${summary.errors})`], ['warnings', `Warnings (${summary.warnings})`], ['ready', `Ready (${summary.ready})`], ['skip', `Skip (${summary.skip})`]] as Array<[Filter, string]>).map(([value, text]) => (
              <Button key={value} size="sm" variant={filter === value ? 'primary' : 'ghost'} aria-pressed={filter === value} onClick={() => setFilter(value)}>{text}</Button>
            ))}
          </div>
          <DataTable
            caption="Import check results"
            columns={resultColumns}
            rows={visibleResults}
            getRowId={(r) => String(r.row)}
            pageSize={50}
            dense
            maxHeight="60vh"
            emptyTitle="No rows in this view"
          />
          <div className="mt-4 flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-end">
            <Input label="Batch label" hint="Shown in the import history" value={label} maxLength={100} onChange={(event) => setLabel(event.target.value)} containerClassName="sm:w-80" />
            <Button
              leftIcon={<Upload aria-hidden className="size-4" />}
              disabled={summary.errors > 0 || summary.ready === 0 || busy}
              loading={busy}
              loadingText="Importing…"
              onClick={() => void commitAll()}
            >
              Import {summary.ready} {IMPORT_KIND_LABEL[dryRun.kind].toLowerCase()}
            </Button>
          </div>
        </Card>
      )}

      <Card as="section" aria-labelledby="import-history" padding="md">
        <SectionHeader title="Import history" description="Undo removes everything a batch added, as long as nothing recorded later depends on it." />
        <DataTable
          caption="Import batches"
          columns={batchColumns}
          rows={batches.data}
          getRowId={(b) => b.id}
          loading={batches.isPending}
          error={batches.error}
          onRetry={() => void batches.refetch()}
          emptyTitle="No imports yet"
          emptyDescription="Batches appear here after you import a file or add an existing record by hand."
          pageSize={20}
          dense
        />
      </Card>

      <ConfirmDialog
        open={undoTarget !== null}
        onOpenChange={(open) => { if (!open) setUndoTarget(null); }}
        destructive
        title="Undo this import?"
        description={undoTarget ? `This removes the ${undoTarget.inserted} ${IMPORT_KIND_LABEL[undoTarget.kind].toLowerCase()} added by “${undoTarget.label}”. The audit log keeps a record.` : undefined}
        confirmLabel="Undo import"
        reasonLabel="Reason"
        minReasonLength={5}
        onConfirm={async (reason) => {
          if (!undoTarget) return;
          try {
            await undo.mutateAsync({ id: undoTarget.id, reason });
            toast.success('Import undone');
          } catch (error) {
            toast.error('Couldn’t undo the import', { description: userMessageForError(error) });
            throw error;
          }
        }}
      />
    </div>
  );
}
