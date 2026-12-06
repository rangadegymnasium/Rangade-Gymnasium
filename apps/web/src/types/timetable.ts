/**
 * Exercise timetable (master SQL section 11.9). One gym-wide weekly timetable, the same for every member, staff
 * member and admin (no per-member plans, no per-branch timetables). Times are Asia/Kolkata wall-clock 'HH:MM';
 * day_of_week 0 = Sunday … 6 = Saturday. Entries and exercises may carry an optional http(s) reference link
 * (e.g. a YouTube video).
 *
 * Managed by admins and trainers (staff whose designation contains "trainer", unless the admin switched
 * manage_timetable off for them, or any staff with manage_timetable on). Everyone else reads.
 */

export interface TimetableExercise {
  name: string;
  sets: number | null;
  /** Reps or a duration, e.g. "12", "8-10", "30 sec". */
  reps: string | null;
  notes: string | null;
  /** Optional reference link (http/https, at most 500 characters). */
  url: string | null;
}

export interface TimetableEntry {
  id: string;
  gym_id: string;
  day_of_week: number;
  start_time: string;
  end_time: string;
  title: string;
  focus: string | null;
  /** Optional reference link for the whole session (http/https). */
  reference_url: string | null;
  exercises: TimetableExercise[];
  trainer_id: string | null;
  trainer_name: string | null;
  is_active: boolean;
  sort_order: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
  updated_by_name: string | null;
}

export interface TimetableInput {
  /** Present = update that entry. */
  id?: string;
  day_of_week: number;
  start_time: string;
  end_time: string;
  title: string;
  focus?: string | null;
  reference_url?: string | null;
  exercises?: TimetableExercise[];
  trainer_id?: string | null;
  is_active?: boolean;
  sort_order?: number;
  notes?: string | null;
}

export interface TimetableFilters {
  day_of_week?: number;
  /** Admin/staff only (ignored for members). */
  include_inactive?: boolean;
}

export interface TimetableList {
  entries: TimetableEntry[];
  /** Whether the signed-in account may create/edit/delete entries. */
  can_manage: boolean;
}

export interface TimetableApi {
  list(filters?: TimetableFilters): Promise<TimetableList>;
  save(input: TimetableInput): Promise<TimetableEntry>;
  /** Copies an entry (times, exercises, links, trainer) to another day. */
  duplicate(id: string, dayOfWeek: number): Promise<TimetableEntry>;
  remove(id: string): Promise<void>;
}
