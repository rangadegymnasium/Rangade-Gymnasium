/** Legacy data import (owner decision 3). Mirrors the 10_4_imports SQL contract. */

export type ImportKind = 'members' | 'memberships' | 'invoices' | 'payments';

/**
 * One CSV row sent to the server. Keys are the template headers; values are the
 * normalised cell text (dates as yyyy-mm-dd when recognised, amounts as plain
 * rupees). `row` is the 1-based spreadsheet row number (header = row 1) and is
 * echoed back in results.
 */
export type ImportRow = { row: number } & Record<string, string | number | null | undefined>;

export type ImportRowAction = 'insert' | 'skip' | 'error';

export interface ImportRowResult {
  row: number;
  ok: boolean;
  errors: string[];
  warnings: string[];
  /** Member / membership / invoice the row was matched to (shape depends on kind). */
  match: Record<string, unknown> | null;
  /** Extra field: what commit will do with this row. */
  action?: ImportRowAction;
}

export interface ImportCommitResult {
  batch_id: string;
  inserted: number;
  skipped: number;
}

export interface ImportBatch {
  id: string;
  kind: ImportKind;
  label: string;
  row_count: number;
  inserted: number;
  skipped: number;
  created_at: string;
  created_by: string | null;
  created_by_name: string | null;
  undone_at: string | null;
  undone_by: string | null;
  undone_by_name: string | null;
  undo_reason: string | null;
  can_undo: boolean;
  /** Why the batch cannot be undone (null when it can). */
  undo_blocker: string | null;
}
