/**
 * Daily steps and water intake (master SQL section 11.13). Members only, own data only: there is no member-id
 * argument anywhere. Dates are Asia/Kolkata business dates (YYYY-MM-DD). Today's steps are read live on the phone
 * (Health Connect / HealthKit) and never stored; only COMPLETED days are logged, once per day (a manual entry
 * corrects a day). Water is a running total changed by the +/- amounts the member taps.
 */

export type StepsSource = 'health_connect' | 'healthkit' | 'manual';

export interface ActivityDay {
  day: string;
  steps: number;
  steps_source: StepsSource | null;
  steps_synced_at: string | null;
  water_ml: number;
  updated_at: string | null;
}

export interface ActivityGoals {
  step_goal: number;
  water_goal_ml: number;
}

export interface ActivityRange {
  from: string;
  to: string;
  /** Server's business date (IST). */
  today: string;
  goals: ActivityGoals;
  /** Oldest first; days with nothing recorded are omitted. */
  days: ActivityDay[];
}

export interface StepDayInput {
  day: string;
  steps: number;
  source: StepsSource;
}

export interface ActivityApi {
  /** Defaults: the last 7 days (today included). */
  range(from?: string, to?: string): Promise<ActivityRange>;
  /**
   * Logs step totals for finished days (before today, at most 31 days back, at most 40 per call). A day already
   * logged is ignored unless the new entry is `manual` (a correction).
   */
  logSteps(days: StepDayInput[]): Promise<{ logged: number; ignored: number }>;
  /** Adds (negative: removes) water for a day (default today). Returns the day after the change. */
  addWater(ml: number, day?: string): Promise<ActivityDay>;
  /** Daily goals; null/undefined keeps the current value. */
  setGoals(goals: Partial<ActivityGoals>): Promise<ActivityGoals>;
}
