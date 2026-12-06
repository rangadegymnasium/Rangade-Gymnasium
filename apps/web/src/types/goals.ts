/**
 * Fitness goals and goal reminders (master SQL section 11.11). A member manages only their own goals;
 * staff/admins get a read-only list (weight goals only with the health_access permission).
 * Dates are Asia/Kolkata business dates (YYYY-MM-DD); reminder times are IST 'HH:MM' on the quarter hour.
 */

export type GoalType = 'weight' | 'attendance' | 'custom';
export type GoalStatus = 'active' | 'achieved' | 'abandoned';
export type GoalDirection = 'increase' | 'decrease';
export type GoalReminderFrequency = 'off' | 'daily' | 'weekly';
export type GoalReminderKind = 'scheduled' | 'deadline_7d' | 'deadline_1d' | 'stale';

export interface GoalReminderSettings {
  frequency: GoalReminderFrequency;
  /** 0 = Sunday … 6 = Saturday; only used when frequency is 'weekly'. */
  weekdays: number[];
  /** IST, 'HH:MM', quarter-hour steps. Also the time for target-date and "no check-in" nudges. */
  time: string;
  /** Optional copies through the gym's WhatsApp / email (member notification preferences still apply). */
  whatsapp: boolean;
  email: boolean;
  /** Nudges 7 days and 1 day before the target date. */
  deadline_nudges: boolean;
  /** Nudge after this many days without a check-in (0 = off). */
  stale_after_days: number;
}

export interface GoalCheckin {
  id: string;
  checkin_date: string;
  value: number;
  note: string | null;
  created_at: string;
}

export interface MemberGoal {
  id: string;
  member_id: string;
  goal_type: GoalType;
  title: string;
  /** 'kg' for weight, 'workouts/week' for attendance, free text for custom goals. */
  unit: string;
  direction: GoalDirection;
  start_value: number;
  target_value: number;
  current_value: number;
  start_date: string;
  target_date: string | null;
  note: string | null;
  status: GoalStatus;
  achieved_at: string | null;
  abandoned_at: string | null;
  last_checkin_date: string | null;
  /** 0–100, rounded down (see lib/goals goalProgressPct). */
  progress_pct: number;
  reached: boolean;
  days_left: number | null;
  reminder: GoalReminderSettings;
  /** Oldest first (latest 60 for the member, 30 in the staff view). */
  checkins: GoalCheckin[];
  checkin_count: number;
  created_at: string;
  updated_at: string;
}

export interface GoalInput {
  /** Required when creating; fixed afterwards. */
  goal_type?: GoalType;
  title?: string;
  /** Custom goals only. */
  unit?: string;
  /** Weight goals: defaults to the latest body measurement when omitted. Attendance: always 0. */
  start_value?: number | null;
  target_value?: number;
  start_date?: string;
  target_date?: string | null;
  note?: string | null;
  reminder?: Partial<GoalReminderSettings>;
}

export interface GoalCheckinInput {
  /** Defaults to today (IST). A second check-in for the same day replaces it. */
  checkin_date?: string;
  value: number;
  note?: string | null;
}

/** In-app goal reminder (member_goal_notifications). channels: in_app plus 'queued' / a reason per optional channel. */
export interface GoalNotification {
  id: string;
  goal_id: string;
  kind: GoalReminderKind;
  title: string;
  body: string;
  goal_title: string;
  due_at: string;
  channels: Record<string, string | boolean>;
}

export interface MemberGoalsView {
  goals: MemberGoal[];
  /** True when weight goals were hidden because the viewer lacks health access. */
  health_restricted: boolean;
  hidden_count: number;
}

export interface GoalsApi {
  /** The signed-in member's goals: active first, then achieved, then abandoned. */
  mine(): Promise<MemberGoal[]>;
  /** Create (id null) or update the member's own goal. Missing keys keep their saved values. */
  save(id: string | null, input: GoalInput): Promise<MemberGoal>;
  setStatus(id: string, status: GoalStatus): Promise<MemberGoal>;
  remove(id: string): Promise<void>;
  saveCheckin(goalId: string, input: GoalCheckinInput): Promise<MemberGoal>;
  removeCheckin(checkinId: string): Promise<MemberGoal>;
  /** In-app goal reminders that are due (last 90 days, newest first). */
  notifications(): Promise<GoalNotification[]>;
  /** Staff/admin read-only view of a member's goals. */
  forMember(memberId: string): Promise<MemberGoalsView>;
}
