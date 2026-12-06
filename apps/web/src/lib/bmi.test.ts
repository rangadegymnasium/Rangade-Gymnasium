import { describe, expect, it } from 'vitest';
import {
  bmiCategory,
  bmiCategoryRanges,
  bmiScalePosition,
  calculateBmi,
  healthyWeightRange,
  normaliseBodyNumbers,
  validateBodyForm,
  type BodyFormValues,
} from './bmi';

const blank: BodyFormValues = { measured_on: '2026-12-01', height_cm: '', weight_kg: '', waist_cm: '', body_fat_pct: '', notes: '' };

describe('calculateBmi', () => {
  it('is kg / m² rounded to one decimal (same as the SQL column)', () => {
    expect(calculateBmi(70, 170)).toBe(24.2);
    expect(calculateBmi(68.4, 170)).toBe(23.7);
    expect(calculateBmi(55, 160)).toBe(21.5);
    expect(calculateBmi(90, 180)).toBe(27.8);
  });
  it('returns null for missing or non-positive inputs', () => {
    expect(calculateBmi(null, 170)).toBeNull();
    expect(calculateBmi(70, 0)).toBeNull();
    expect(calculateBmi(-5, 170)).toBeNull();
    expect(calculateBmi(Number.NaN, 170)).toBeNull();
  });
});

describe('bmiCategory', () => {
  it('uses the Asian-Indian cut-offs by default', () => {
    expect(bmiCategory(18.4)).toBe('underweight');
    expect(bmiCategory(18.5)).toBe('normal');
    expect(bmiCategory(22.9)).toBe('normal');
    expect(bmiCategory(23)).toBe('overweight');
    expect(bmiCategory(24.9)).toBe('overweight');
    expect(bmiCategory(25)).toBe('obese');
  });
  it('supports the WHO international cut-offs', () => {
    expect(bmiCategory(23, 'who')).toBe('normal');
    expect(bmiCategory(24.9, 'who')).toBe('normal');
    expect(bmiCategory(25, 'who')).toBe('overweight');
    expect(bmiCategory(29.9, 'who')).toBe('overweight');
    expect(bmiCategory(30, 'who')).toBe('obese');
  });
  it('describes the ranges for the legend', () => {
    expect(bmiCategoryRanges('asian').map((r) => r.range)).toEqual(['below 18.5', '18.5–22.9', '23–24.9', '25 and above']);
    expect(bmiCategoryRanges('who').map((r) => r.range)).toEqual(['below 18.5', '18.5–24.9', '25–29.9', '30 and above']);
  });
});

describe('healthyWeightRange', () => {
  it('gives the normal-BMI weight band for a height', () => {
    expect(healthyWeightRange(170)).toEqual({ min: 53.5, max: 66.2 });
    expect(healthyWeightRange(170, 'who')).toEqual({ min: 53.5, max: 72 });
    expect(healthyWeightRange(null)).toBeNull();
  });
});

describe('bmiScalePosition', () => {
  it('clamps to the 15–35 display scale', () => {
    expect(bmiScalePosition(10)).toBe(0);
    expect(bmiScalePosition(25)).toBe(50);
    expect(bmiScalePosition(50)).toBe(100);
  });
});

describe('validateBodyForm', () => {
  const today = '2026-12-06';
  it('accepts a full entry and rounds to one decimal', () => {
    const r = validateBodyForm({ ...blank, height_cm: '170', weight_kg: '68,44', waist_cm: '84.25' }, today);
    expect(r).toEqual({ ok: true, value: { measured_on: '2026-12-01', height_cm: 170, weight_kg: 68.4, waist_cm: 84.3, body_fat_pct: null, notes: null, bmi: 23.7 } });
  });
  it('uses the last height when height is left blank', () => {
    const r = validateBodyForm({ ...blank, weight_kg: '70' }, today, 170);
    expect(r.ok && r.value.height_cm).toBe(170);
  });
  it('requires height on the first entry and weight always', () => {
    const r = validateBodyForm(blank, today);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.weight_kg).toMatch(/weight/i);
      expect(r.errors.height_cm).toMatch(/height/i);
    }
  });
  it('rejects implausible values, future dates and long notes', () => {
    const cases: Array<[Partial<BodyFormValues>, keyof BodyFormValues]> = [
      [{ height_cm: '170', weight_kg: '7' }, 'weight_kg'],
      [{ height_cm: '170', weight_kg: '400' }, 'weight_kg'],
      [{ height_cm: '30', weight_kg: '70' }, 'height_cm'],
      [{ height_cm: 'abc', weight_kg: '70' }, 'height_cm'],
      [{ height_cm: '100', weight_kg: '290' }, 'weight_kg'],
      [{ height_cm: '170', weight_kg: '70', waist_cm: '10' }, 'waist_cm'],
      [{ height_cm: '170', weight_kg: '70', body_fat_pct: '90' }, 'body_fat_pct'],
      [{ height_cm: '170', weight_kg: '70', measured_on: '2026-12-07' }, 'measured_on'],
      [{ height_cm: '170', weight_kg: '70', notes: 'x'.repeat(301) }, 'notes'],
    ];
    for (const [patch, field] of cases) {
      const r = validateBodyForm({ ...blank, ...patch }, today);
      expect(r.ok, JSON.stringify(patch)).toBe(false);
      if (!r.ok) expect(r.errors[field], JSON.stringify(patch)).toBeTruthy();
    }
  });
});

describe('normaliseBodyNumbers', () => {
  it('turns numeric strings from Postgres into numbers', () => {
    expect(normaliseBodyNumbers({ bmi: '23.5', weight_kg: '68.0', waist_cm: null })).toEqual({ bmi: 23.5, weight_kg: 68, waist_cm: null });
  });
});
