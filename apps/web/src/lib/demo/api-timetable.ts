import { ApiError } from '@/lib/api/errors';
import { canManageTimetable, cleanExercises, cleanUrl, filterEntries, timetableInputProblem } from '@/lib/timetable';
import type { TimetableApi, TimetableEntry } from '@/types/timetable';
import { addAudit, commit, currentProfile, db, newId, nowIso } from './helpers';
import type { DemoDb, DemoProfile } from './types';

/**
 * Demo exercise timetable (mirrors master section 11.9): one gym-wide timetable. Stored on the demo database under
 * an extra key and starts empty (no seed data, owner request).
 */
type TimetableDb = DemoDb & { timetable_entries?: TimetableEntry[] };

function store(database: DemoDb): TimetableEntry[] {
  const extended = database as TimetableDb;
  if (!Array.isArray(extended.timetable_entries)) extended.timetable_entries = [];
  return extended.timetable_entries;
}

function canManage(database: DemoDb, profile: DemoProfile): boolean {
  const staff = database.staff.find((s) => s.id === profile.staff_id && s.employment_status === 'active');
  return canManageTimetable(profile.role, profile.permissions, staff?.designation);
}

function requireManager(database: DemoDb): DemoProfile {
  const profile = currentProfile(database);
  if (!canManage(database, profile)) throw new ApiError('FORBIDDEN', 'Only the owner, admins and trainers can change the timetable.');
  return profile;
}

/** The trainer's name follows the staff record (like the SQL json helper's join). */
function present(database: DemoDb, entry: TimetableEntry): TimetableEntry {
  const trainer = entry.trainer_id ? database.staff.find((s) => s.id === entry.trainer_id) : undefined;
  return { ...entry, exercises: entry.exercises.map((x) => ({ ...x })), trainer_name: trainer?.full_name ?? null };
}

export const demoTimetableApi: TimetableApi = {
  async list(filters = {}) {
    const database = db();
    const profile = currentProfile(database);
    return {
      entries: filterEntries(store(database), filters, profile.role === 'member').map((e) => present(database, e)),
      can_manage: canManage(database, profile),
    };
  },

  async save(input) {
    const database = db();
    const profile = requireManager(database);
    const problem = timetableInputProblem(input);
    if (problem) throw new ApiError('VALIDATION', problem);
    if (input.trainer_id && !database.staff.some((s) => s.id === input.trainer_id && s.employment_status === 'active')) {
      throw new ApiError('VALIDATION', 'Choose an active staff member as the trainer.');
    }
    const entries = store(database);
    const existing = input.id ? entries.find((e) => e.id === input.id) : undefined;
    if (input.id && !existing) throw new ApiError('NOT_FOUND', 'Timetable entry not found.');
    const now = nowIso();
    const values = {
      day_of_week: input.day_of_week,
      start_time: input.start_time,
      end_time: input.end_time,
      title: input.title.trim(),
      focus: input.focus?.trim() || null,
      reference_url: cleanUrl(input.reference_url),
      exercises: cleanExercises(input.exercises),
      trainer_id: input.trainer_id || null,
      is_active: input.is_active ?? true,
      sort_order: input.sort_order ?? 0,
      notes: input.notes?.trim() || null,
      updated_at: now,
      updated_by_name: profile.display_name,
    };
    let saved: TimetableEntry;
    if (existing) {
      const before = { ...existing };
      Object.assign(existing, values);
      saved = existing;
      addAudit(database, 'timetable.entry_updated', 'timetable_entry', existing.id, { context: { before, after: existing }, profile });
    } else {
      saved = { id: newId(), gym_id: database.gym.id, created_at: now, trainer_name: null, ...values };
      entries.push(saved);
      addAudit(database, 'timetable.entry_created', 'timetable_entry', saved.id, { context: { after: saved }, profile });
    }
    commit(database);
    return present(database, saved);
  },

  async duplicate(id, dayOfWeek) {
    const database = db();
    const profile = requireManager(database);
    const entries = store(database);
    const source = entries.find((e) => e.id === id);
    if (!source) throw new ApiError('NOT_FOUND', 'Timetable entry not found.');
    if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) throw new ApiError('VALIDATION', 'Choose a day of the week.');
    const now = nowIso();
    const copy: TimetableEntry = {
      ...source, id: newId(), day_of_week: dayOfWeek, exercises: source.exercises.map((x) => ({ ...x })),
      created_at: now, updated_at: now, updated_by_name: profile.display_name,
    };
    entries.push(copy);
    addAudit(database, 'timetable.entry_duplicated', 'timetable_entry', copy.id, { context: { source_id: id, after: copy }, profile });
    commit(database);
    return present(database, copy);
  },

  async remove(id) {
    const database = db();
    const profile = requireManager(database);
    const entries = store(database);
    const index = entries.findIndex((e) => e.id === id);
    if (index < 0) throw new ApiError('NOT_FOUND', 'Timetable entry not found.');
    const [removed] = entries.splice(index, 1);
    addAudit(database, 'timetable.entry_deleted', 'timetable_entry', id, { context: { before: removed }, profile });
    commit(database);
  },
};
