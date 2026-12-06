/**
 * BMI and body measurements (master SQL section 11.10). Health-type data: a member sees only their own;
 * admins/staff need the health_access permission and every view/entry they make is access-logged.
 * Dates are Asia/Kolkata business dates (YYYY-MM-DD). BMI is computed by the server (kg / m², 1 decimal).
 */

export interface BodyMeasurement {
  id: string;
  member_id: string;
  measured_on: string;
  height_cm: number;
  weight_kg: number;
  bmi: number;
  waist_cm: number | null;
  body_fat_pct: number | null;
  notes: string | null;
  recorded_by: string | null;
  recorded_by_name: string | null;
  recorded_role: 'admin' | 'staff' | 'member' | null;
  created_at: string;
  updated_at: string;
}

/** Latest entry summary (also what `body_latest_for_member` returns in SQL). */
export interface BodyLatest {
  id: string;
  member_id: string;
  measured_on: string;
  weight_kg: number;
  height_cm: number;
  bmi: number;
  waist_cm: number | null;
  body_fat_pct: number | null;
}

export interface BodyMeasurementList {
  member_id: string;
  /** Newest first (up to 500). */
  entries: BodyMeasurement[];
  latest: BodyMeasurement | null;
  /** Height of the latest entry, so members only need to enter their weight next time. */
  last_height_cm: number | null;
}

export interface BodyMeasurementInput {
  /** Set to edit an existing entry. Without it, a save for a date that already has an entry replaces it. */
  id?: string;
  /** Defaults to today (IST). */
  measured_on?: string;
  /** Defaults to the last recorded height. */
  height_cm?: number;
  weight_kg: number;
  waist_cm?: number | null;
  body_fat_pct?: number | null;
  notes?: string | null;
}

export interface BodyApi {
  /** Entries for a member. Members: omit memberId (or pass their own). Admin/staff: requires health access; logged. */
  list(memberId?: string): Promise<BodyMeasurementList>;
  /** Latest entry or null. Members: omit memberId. Useful for linking a weight goal to the current weight. */
  latest(memberId?: string): Promise<BodyLatest | null>;
  save(memberId: string | undefined, input: BodyMeasurementInput): Promise<BodyMeasurement>;
  remove(id: string): Promise<void>;
}
