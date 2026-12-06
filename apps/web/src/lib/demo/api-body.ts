import { ApiError } from '@/lib/api/errors';
import { gymToday } from '@/lib/dates';
import { BODY_LIMITS, calculateBmi, round1 } from '@/lib/bmi';
import type { BodyApi, BodyLatest, BodyMeasurement, BodyMeasurementInput } from '@/types/body';
import { addAudit, commit, currentProfile, db, hasHealthAccess, newId, nowIso } from './helpers';
import type { DemoDb, DemoProfile } from './types';

/**
 * Demo body measurements (mirrors master section 11.10). Stored on the demo database under an extra key;
 * nothing is seeded. Members use only their own record; admin/staff need health access and are access-logged.
 */
type BodyDb = DemoDb & { body_measurements?: BodyMeasurement[] };

function rows(database: DemoDb): BodyMeasurement[] {
  const d = database as BodyDb;
  if (!Array.isArray(d.body_measurements)) d.body_measurements = [];
  return d.body_measurements;
}

function byNewest(a: BodyMeasurement, b: BodyMeasurement): number {
  return b.measured_on.localeCompare(a.measured_on) || b.updated_at.localeCompare(a.updated_at);
}

/** Mirrors body_member_internal(): returns the member id the caller may use. */
function resolveMember(database: DemoDb, profile: DemoProfile, memberId: string | undefined | null): string {
  if (profile.role === 'member') {
    const own = database.members.find((m) => m.id === profile.member_id && m.status !== 'cancelled');
    if (!own) throw new ApiError('FORBIDDEN', 'No active member record is linked to this account.');
    if (memberId && memberId !== own.id) throw new ApiError('FORBIDDEN', 'You can only see your own body measurements.');
    return own.id;
  }
  if (!memberId) throw new ApiError('VALIDATION', 'Choose a member.');
  if (!database.members.some((m) => m.id === memberId)) throw new ApiError('NOT_FOUND', 'Member record not found.');
  if (!hasHealthAccess(profile)) {
    throw new ApiError('FORBIDDEN', 'Body measurements are health information. You need the health access permission.');
  }
  return memberId;
}

function logAccess(database: DemoDb, profile: DemoProfile, memberId: string, kind: 'body_view' | 'body_record'): void {
  if (profile.role === 'member') return;
  const member = database.members.find((m) => m.id === memberId);
  database.health_access_log.unshift({
    id: newId(),
    member_id: memberId,
    member_name: member?.full_name ?? '',
    member_code: member?.member_code ?? '',
    accessed_by: profile.id,
    accessed_by_name: profile.display_name,
    actor_role: profile.role,
    access_kind: kind,
    accessed_at: nowIso(),
  });
}

function toLatest(row: BodyMeasurement | undefined): BodyLatest | null {
  if (!row) return null;
  const { id, member_id, measured_on, weight_kg, height_cm, bmi, waist_cm, body_fat_pct } = row;
  return { id, member_id, measured_on, weight_kg, height_cm, bmi, waist_cm, body_fat_pct };
}

function num(value: unknown, field: keyof typeof BODY_LIMITS, label: string, unit: string): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) throw new ApiError('VALIDATION', `${label} must be a number.`, { details: { field } });
  const rounded = round1(n);
  const limits = BODY_LIMITS[field] as { min: number; max: number };
  if (rounded < limits.min || rounded > limits.max) {
    throw new ApiError('VALIDATION', `${label} must be between ${limits.min} and ${limits.max} ${unit}.`, { details: { field } });
  }
  return rounded;
}

export const demoBodyApi: BodyApi = {
  async list(memberId) {
    const database = db();
    const profile = currentProfile(database);
    const id = resolveMember(database, profile, memberId);
    const entries = rows(database).filter((r) => r.member_id === id).sort(byNewest).slice(0, 500);
    if (profile.role !== 'member') {
      logAccess(database, profile, id, 'body_view');
      addAudit(database, 'body_measurement.viewed', 'member', id, { context: { member_id: id } });
      commit(database);
    }
    return { member_id: id, entries, latest: entries[0] ?? null, last_height_cm: entries[0]?.height_cm ?? null };
  },

  async latest(memberId) {
    const database = db();
    const profile = currentProfile(database);
    const id = resolveMember(database, profile, memberId);
    if (profile.role !== 'member') {
      logAccess(database, profile, id, 'body_view');
      commit(database);
    }
    return toLatest(rows(database).filter((r) => r.member_id === id).sort(byNewest)[0]);
  },

  async save(memberId, input: BodyMeasurementInput) {
    const database = db();
    const profile = currentProfile(database);
    const id = resolveMember(database, profile, memberId);
    const all = rows(database);
    const mine = all.filter((r) => r.member_id === id).sort(byNewest);
    const existing = input.id ? mine.find((r) => r.id === input.id) : undefined;
    if (input.id && !existing) throw new ApiError('NOT_FOUND', 'Measurement not found.');

    const today = gymToday();
    const date = (input.measured_on ?? '').trim() || existing?.measured_on || today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new ApiError('VALIDATION', 'Enter a valid date.');
    if (date > today) throw new ApiError('VALIDATION', 'The date cannot be in the future.');
    if (date < '2000-01-01') throw new ApiError('VALIDATION', 'The date is too far in the past.');

    const weight = num(input.weight_kg, 'weight_kg', 'Weight', 'kg');
    if (weight === null) throw new ApiError('VALIDATION', 'Enter your weight in kg.');
    const height = num(input.height_cm, 'height_cm', 'Height', 'cm') ?? existing?.height_cm ?? mine[0]?.height_cm ?? null;
    if (height === null) throw new ApiError('VALIDATION', 'Enter your height in cm.');
    const waist = num(input.waist_cm, 'waist_cm', 'Waist', 'cm');
    const fat = num(input.body_fat_pct, 'body_fat_pct', 'Body fat', '%');
    const notes = (input.notes ?? '').trim() || null;
    if (notes && notes.length > BODY_LIMITS.notes.max) throw new ApiError('VALIDATION', 'Keep the note under 300 characters.');
    const bmi = calculateBmi(weight, height)!;
    if (bmi < BODY_LIMITS.bmi.min || bmi > BODY_LIMITS.bmi.max) {
      throw new ApiError('VALIDATION', `Please check the height and weight: they give a BMI of ${bmi}, which is outside the plausible range.`);
    }

    const now = nowIso();
    const sameDay = mine.find((r) => r.measured_on === date && r.id !== existing?.id);
    if (existing && sameDay) throw new ApiError('CONFLICT', 'There is already an entry for that date. Edit that entry instead.');
    const target = existing ?? sameDay;
    const values = {
      measured_on: date, height_cm: height, weight_kg: weight, bmi, waist_cm: waist, body_fat_pct: fat, notes,
      recorded_by: profile.id, recorded_by_name: profile.display_name, recorded_role: profile.role, updated_at: now,
    };
    let saved: BodyMeasurement;
    if (target) {
      Object.assign(target, values);
      saved = target;
    } else {
      saved = { id: newId(), member_id: id, created_at: now, ...values };
      all.push(saved);
    }
    logAccess(database, profile, id, 'body_record');
    addAudit(database, 'body_measurement.recorded', 'body_measurement', saved.id, { context: { member_id: id, measured_on: date, self: profile.role === 'member' } });
    commit(database);
    return { ...saved };
  },

  async remove(measurementId) {
    const database = db();
    const profile = currentProfile(database);
    const all = rows(database);
    const row = all.find((r) => r.id === measurementId);
    if (!row) throw new ApiError('NOT_FOUND', 'Measurement not found.');
    resolveMember(database, profile, row.member_id);
    all.splice(all.indexOf(row), 1);
    logAccess(database, profile, row.member_id, 'body_record');
    addAudit(database, 'body_measurement.deleted', 'body_measurement', row.id, { context: { member_id: row.member_id, measured_on: row.measured_on, self: profile.role === 'member' } });
    commit(database);
  },
};
