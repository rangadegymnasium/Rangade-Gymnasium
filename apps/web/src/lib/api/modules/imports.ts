import type { ImportBatch, ImportCommitResult, ImportKind, ImportRow, ImportRowResult } from '@/types/imports';

/** Legacy data import API namespace (api.imports). Requires the import_data permission. */
export interface ImportsApi {
  /** Dry run: per-row errors/warnings/match for at most 500 rows. Writes nothing (except an audit entry). */
  validate(kind: ImportKind, rows: ImportRow[]): Promise<ImportRowResult[]>;
  /** All-or-nothing commit of at most 500 rows as one batch. Fails with VALIDATION (details = failing rows) if any row has errors. */
  commit(kind: ImportKind, rows: ImportRow[], label: string): Promise<ImportCommitResult>;
  /** Latest 200 batches with undo eligibility. */
  batches(): Promise<ImportBatch[]>;
  /** Removes a batch's rows; CONFLICT (with the reason) when later records depend on it. */
  undo(batchId: string, reason: string): Promise<ImportBatch>;
}

type Rpc = <T>(name: string, args?: Record<string, unknown>) => Promise<T>;

export function createSupabaseImportsApi(rpc: Rpc): ImportsApi {
  return {
    async validate(kind, rows) {
      return (await rpc<ImportRowResult[]>('import_validate', { p_kind: kind, p_rows: rows })) ?? [];
    },
    commit: (kind, rows, label) => rpc<ImportCommitResult>('import_commit', { p_kind: kind, p_rows: rows, p_label: label }),
    async batches() {
      return (await rpc<ImportBatch[]>('import_batches_list')) ?? [];
    },
    undo: (batchId, reason) => rpc<ImportBatch>('import_batch_undo', { p_batch_id: batchId, p_reason: reason }),
  };
}
