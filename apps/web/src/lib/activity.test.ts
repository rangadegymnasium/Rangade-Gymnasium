import { afterEach, describe, expect, it } from 'vitest';
import {
  buildSeries,
  completedDaysToLog,
  goalPercent,
  lastDays,
  parseWholeNumber,
  peekWaterUndo,
  popWaterUndo,
  pushWaterUndo,
  stepsToKm,
} from './activity';
import type { ActivityDay } from '@/types/activity';

const day = (d: string, steps: number, water_ml = 0): ActivityDay => ({
  day: d, steps, water_ml, steps_source: steps ? 'health_connect' : null, steps_synced_at: null, updated_at: null,
});

describe('step and water helpers', () => {
  it('estimates km from steps (0.762 m stride, 1 decimal)', () => {
    expect(stepsToKm(3319)).toBe(2.5);
    expect(stepsToKm(10000)).toBe(7.6);
    expect(stepsToKm(0)).toBe(0);
    expect(stepsToKm(-5)).toBe(0);
    expect(stepsToKm(Number.NaN)).toBe(0);
  });

  it('caps goal percent at 100 and handles no goal', () => {
    expect(goalPercent(4000, 8000)).toBe(50);
    expect(goalPercent(12000, 8000)).toBe(100);
    expect(goalPercent(100, 0)).toBe(0);
  });

  it('lists the last N days ending on a date', () => {
    expect(lastDays(3, '2026-03-01')).toEqual(['2026-02-27', '2026-02-28', '2026-03-01']);
  });

  it('builds a 7-day series from history with the live value for today only', () => {
    const series = buildSeries([day('2026-12-01', 9000, 300), day('2026-12-07', 0, 750)], { to: '2026-12-07', liveTodaySteps: 4321.4 });
    expect(series).toHaveLength(7);
    expect(series[0]).toMatchObject({ day: '2026-12-01', steps: 9000, water_ml: 300, isToday: false, live: false });
    expect(series[3]).toMatchObject({ steps: 0, water_ml: 0 });
    expect(series[6]).toMatchObject({ day: '2026-12-07', steps: 4321, water_ml: 750, isToday: true, live: true });
    expect(buildSeries([], { to: '2026-12-07' })[6]).toMatchObject({ steps: 0, live: false });
  });

  it('parses whole numbers within a range', () => {
    expect(parseWholeNumber(' 2,500 ', 1, 5000)).toEqual({ value: 2500, error: null });
    expect(parseWholeNumber('', 1, 5000).error).toBe('required');
    expect(parseWholeNumber('12.5', 1, 5000).error).toBe('whole');
    expect(parseWholeNumber('-3', 1, 5000).error).toBe('whole');
    expect(parseWholeNumber('6000', 1, 5000).error).toBe('range');
  });

  it('picks only completed, not-yet-logged days with steps, capped and sorted', () => {
    const daily = [
      { day: '2026-12-07', steps: 5000 }, // today: never logged
      { day: '2026-12-06', steps: 8000.6 },
      { day: '2026-12-05', steps: 0 }, // nothing to log
      { day: '2026-12-04', steps: 250000 }, // capped
      { day: '2026-12-02', steps: 100 }, // already logged
      { day: '2026-11-20', steps: 100 }, // outside the window
    ];
    expect(completedDaysToLog(daily, 'healthkit', { today: '2026-12-07', lastLoggedDay: '2026-12-02' })).toEqual([
      { day: '2026-12-04', steps: 100000, source: 'healthkit' },
      { day: '2026-12-06', steps: 8001, source: 'healthkit' },
    ]);
    expect(completedDaysToLog(daily, 'health_connect', { today: '2026-12-07', lastLoggedDay: '2026-12-06' })).toEqual([]);
  });
});

describe('water undo stack', () => {
  afterEach(() => sessionStorage.clear());

  it('undoes the newest quick-add of the same day only', () => {
    expect(peekWaterUndo('2026-12-07')).toBeNull();
    pushWaterUndo(250, '2026-12-07');
    pushWaterUndo(500, '2026-12-07');
    expect(peekWaterUndo('2026-12-07')).toBe(500);
    expect(popWaterUndo('2026-12-07')).toBe(500);
    expect(popWaterUndo('2026-12-07')).toBe(250);
    expect(popWaterUndo('2026-12-07')).toBeNull();
    pushWaterUndo(250, '2026-12-06');
    expect(peekWaterUndo('2026-12-07')).toBeNull();
    pushWaterUndo(300, '2026-12-07');
    expect(popWaterUndo('2026-12-07')).toBe(300);
  });
});
