/**
 * BMI helpers (adult). BMI = weight (kg) / height (m)², rounded to one decimal — the same formula as the
 * stored column in master SQL section 11.10.
 *
 * Two sets of adult cut-offs:
 *  - Asian-Indian (default for this gym): Underweight < 18.5, Normal 18.5–22.9, Overweight 23–24.9, Obese ≥ 25
 *    (Indian consensus guidance / WHO expert consultation for Asian populations, which carry higher risk at a lower BMI).
 *  - WHO international: Underweight < 18.5, Normal 18.5–24.9, Overweight 25–29.9, Obese ≥ 30.
 * BMI is a screening number, not a diagnosis (it does not separate muscle from fat).
 */

import { translate } from '@/lib/i18n/store';

export type BmiStandard = 'asian' | 'who';
export type BmiCategory = 'underweight' | 'normal' | 'overweight' | 'obese';

/** Plausible input ranges. Must match the checks in SQL section 11.10. */
export const BODY_LIMITS = {
  height_cm: { min: 100, max: 250 },
  weight_kg: { min: 20, max: 300 },
  waist_cm: { min: 40, max: 200 },
  body_fat_pct: { min: 3, max: 70 },
  bmi: { min: 10, max: 70 },
  notes: { max: 300 },
} as const;

/** Lower bounds of overweight and obese (normal starts at 18.5 in both). */
const CUTOFFS: Record<BmiStandard, { normal: number; overweight: number; obese: number }> = {
  asian: { normal: 18.5, overweight: 23, obese: 25 },
  who: { normal: 18.5, overweight: 25, obese: 30 },
};

export const DEFAULT_BMI_STANDARD: BmiStandard = 'asian';

export const BMI_STANDARD_LABEL: Record<BmiStandard, string> = {
  asian: 'Asian-Indian cut-offs',
  who: 'WHO international cut-offs',
};

export const BMI_CATEGORY_LABEL: Record<BmiCategory, string> = {
  underweight: 'Underweight',
  normal: 'Healthy range',
  overweight: 'Overweight',
  obese: 'Obese',
};

export const BMI_CATEGORY_TONE: Record<BmiCategory, 'info' | 'positive' | 'warn' | 'danger'> = {
  underweight: 'info',
  normal: 'positive',
  overweight: 'warn',
  obese: 'danger',
};

export function round1(value: number): number {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

/** BMI rounded to one decimal, or null when the inputs are missing or not positive. */
export function calculateBmi(weightKg: number | null | undefined, heightCm: number | null | undefined): number | null {
  if (!weightKg || !heightCm || weightKg <= 0 || heightCm <= 0 || !Number.isFinite(weightKg) || !Number.isFinite(heightCm)) return null;
  const metres = heightCm / 100;
  return round1(weightKg / (metres * metres));
}

export function bmiCategory(bmi: number, standard: BmiStandard = DEFAULT_BMI_STANDARD): BmiCategory {
  const c = CUTOFFS[standard];
  if (bmi < c.normal) return 'underweight';
  if (bmi < c.overweight) return 'normal';
  if (bmi < c.obese) return 'overweight';
  return 'obese';
}

/** Human ranges for a legend, e.g. Asian: Normal "18.5–22.9". */
export function bmiCategoryRanges(standard: BmiStandard = DEFAULT_BMI_STANDARD): Array<{ category: BmiCategory; range: string }> {
  const c = CUTOFFS[standard];
  const below = (n: number) => (n - 0.1).toFixed(1);
  return [
    { category: 'underweight', range: `below ${c.normal}` },
    { category: 'normal', range: `${c.normal}–${below(c.overweight)}` },
    { category: 'overweight', range: `${c.overweight}–${below(c.obese)}` },
    { category: 'obese', range: `${c.obese} and above` },
  ];
}

/** Weight range (kg, 1 decimal) that keeps BMI in the normal band for this height. */
export function healthyWeightRange(heightCm: number | null | undefined, standard: BmiStandard = DEFAULT_BMI_STANDARD): { min: number; max: number } | null {
  if (!heightCm || heightCm <= 0) return null;
  const m2 = (heightCm / 100) ** 2;
  const c = CUTOFFS[standard];
  return { min: round1(c.normal * m2), max: round1((c.overweight - 0.1) * m2) };
}

/** Position (0–100 %) of a BMI on a 15–35 display scale, for the gauge marker. */
export function bmiScalePosition(bmi: number): number {
  const min = 15;
  const max = 35;
  return Math.min(100, Math.max(0, ((bmi - min) / (max - min)) * 100));
}

export interface BodyFormValues {
  measured_on: string;
  height_cm: string;
  weight_kg: string;
  waist_cm: string;
  body_fat_pct: string;
  notes: string;
}

export type BodyFormErrors = Partial<Record<keyof BodyFormValues, string>>;

function parseNumber(raw: string): number | null | 'invalid' {
  const text = raw.trim().replace(',', '.');
  if (!text) return null;
  if (!/^\d{1,3}(\.\d+)?$/.test(text)) return 'invalid';
  return round1(Number(text));
}

/**
 * Validates the body form (same rules as the server). Returns parsed values or field errors.
 * `fallbackHeight` is the last recorded height, used when the height field is left empty.
 */
export function validateBodyForm(
  values: BodyFormValues,
  today: string,
  fallbackHeight?: number | null,
): { ok: true; value: { measured_on: string; height_cm: number; weight_kg: number; waist_cm: number | null; body_fat_pct: number | null; notes: string | null; bmi: number } } | { ok: false; errors: BodyFormErrors } {
  const errors: BodyFormErrors = {};
  const range = (key: 'height_cm' | 'weight_kg' | 'waist_cm' | 'body_fat_pct', label: string, unit: string, required: () => string | null) => {
    const parsed = parseNumber(values[key]);
    const limits = BODY_LIMITS[key];
    if (parsed === 'invalid') errors[key] = translate('shared.body.notNumber', { label });
    else if (parsed === null) { const message = required(); if (message) errors[key] = message; }
    else if (parsed < limits.min || parsed > limits.max) errors[key] = translate('shared.body.outOfRange', { label, min: String(limits.min), max: String(limits.max), unit });
    return typeof parsed === 'number' ? parsed : null;
  };
  const weight = range('weight_kg', translate('shared.body.weight'), 'kg', () => translate('shared.body.enterWeight'));
  const heightTyped = range('height_cm', translate('shared.body.height'), 'cm', () => (fallbackHeight ? null : translate('shared.body.enterHeight')));
  const height = errors.height_cm ? null : heightTyped ?? fallbackHeight ?? null;
  const waist = range('waist_cm', translate('shared.body.waist'), 'cm', () => null);
  const fat = range('body_fat_pct', translate('shared.body.bodyFat'), '%', () => null);
  const date = values.measured_on.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) errors.measured_on = translate('shared.body.chooseDate');
  else if (date > today) errors.measured_on = translate('shared.body.dateFuture');
  else if (date < '2000-01-01') errors.measured_on = translate('shared.body.dateTooOld');
  const notes = values.notes.trim();
  if (notes.length > BODY_LIMITS.notes.max) errors.notes = translate('shared.body.noteTooLong', { max: BODY_LIMITS.notes.max });
  const bmi = calculateBmi(weight, height);
  if (bmi !== null && !errors.weight_kg && !errors.height_cm && (bmi < BODY_LIMITS.bmi.min || bmi > BODY_LIMITS.bmi.max)) {
    errors.weight_kg = translate('shared.body.bmiCheck', { bmi: String(bmi) });
  }
  if (Object.keys(errors).length > 0 || weight === null || height === null || bmi === null) return { ok: false, errors };
  return { ok: true, value: { measured_on: date, height_cm: height, weight_kg: weight, waist_cm: waist, body_fat_pct: fat, notes: notes || null, bmi } };
}

/** Postgres numeric values can arrive as strings; normalise a measurement-like row. */
export function normaliseBodyNumbers<T extends object>(row: T): T {
  const copy = { ...row } as Record<string, unknown>;
  for (const key of ['height_cm', 'weight_kg', 'bmi', 'waist_cm', 'body_fat_pct']) {
    if (typeof copy[key] === 'string') copy[key] = Number(copy[key]);
  }
  return copy as T;
}
