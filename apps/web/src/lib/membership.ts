import { addDaysToDate, addMonthsToDate, daysBetween, daysUntil, gymToday, subtractDaysFromDate } from '@/lib/dates';
import { computeInvoiceTotals } from '@/lib/money';
import type { MemberStatus, Membership, MembershipPlan, MembershipStatus } from '@/types/domain';

export interface PlanDuration {
  duration_months: number;
  duration_days: number | null;
}

/**
 * Membership periods are inclusive: a one-month plan starting 1 Jan ends 31 Jan.
 * Custom plans may specify an exact number of days instead of months.
 */
export function computeMembershipEndDate(startDate: string, plan: PlanDuration): string {
  if (plan.duration_days && plan.duration_days > 0) {
    return addDaysToDate(startDate, plan.duration_days - 1);
  }
  const months = Math.max(1, plan.duration_months);
  return subtractDaysFromDate(addMonthsToDate(startDate, months), 1);
}

export function computeMembershipDueDate(startDate: string): string {
  return startDate;
}

export function defaultRenewalStart(previousEndDate: string, today = gymToday()): string {
  const nextDay = addDaysToDate(previousEndDate, 1);
  return nextDay < today ? today : nextDay;
}

export interface EffectiveStatusInput {
  startDate: string;
  endDate: string;
  graceDays: number;
  expiringSoonDays: number;
  today?: string;
  freezeStart?: string | null;
  freezeEnd?: string | null;
  onHold?: boolean;
  cancelled?: boolean;
}

export interface EffectiveStatus {
  status: MembershipStatus;
  daysRemaining: number | null;
  inGrace: boolean;
  graceDaysRemaining: number;
  expiredOn: string | null;
}

/**
 * Expiry is calculated in the gym timezone. The grace period keeps a membership
 * usable after end_date but does not change the contractual end date.
 */
export function deriveMembershipStatus(input: EffectiveStatusInput): EffectiveStatus {
  const today = input.today ?? gymToday();
  if (input.cancelled) {
    return { status: 'cancelled', daysRemaining: null, inGrace: false, graceDaysRemaining: 0, expiredOn: input.endDate };
  }
  if (input.onHold) {
    return { status: 'on_hold', daysRemaining: daysUntil(input.endDate, today), inGrace: false, graceDaysRemaining: 0, expiredOn: null };
  }
  if (input.freezeStart && input.freezeEnd && today >= input.freezeStart && today <= input.freezeEnd) {
    return { status: 'frozen', daysRemaining: daysUntil(input.endDate, today), inGrace: false, graceDaysRemaining: 0, expiredOn: null };
  }
  if (input.startDate > today) {
    return { status: 'upcoming', daysRemaining: daysUntil(input.endDate, today), inGrace: false, graceDaysRemaining: 0, expiredOn: null };
  }

  const days = daysUntil(input.endDate, today) ?? 0;
  if (days >= 0) {
    return {
      status: days <= input.expiringSoonDays ? 'expiring_soon' : 'active',
      daysRemaining: days,
      inGrace: false,
      graceDaysRemaining: 0,
      expiredOn: null,
    };
  }

  const graceDays = Math.max(0, input.graceDays);
  if (graceDays > 0) {
    const graceEnd = addDaysToDate(input.endDate, graceDays);
    const graceRemaining = daysUntil(graceEnd, today) ?? 0;
    if (today <= graceEnd) {
      return {
        status: 'active',
        daysRemaining: days,
        inGrace: true,
        graceDaysRemaining: graceRemaining,
        expiredOn: graceEnd,
      };
    }
  }

  return {
    status: 'expired',
    daysRemaining: days,
    inGrace: false,
    graceDaysRemaining: 0,
    expiredOn: input.endDate,
  };
}

export function deriveMemberStatus(
  memberships: Array<Pick<Membership, 'start_date' | 'end_date' | 'status' | 'grace_days' | 'freeze_start' | 'freeze_end'>>,
  options: { expiringSoonDays: number; today?: string; manualStatus?: MemberStatus } = { expiringSoonDays: 7 },
): MemberStatus {
  if (options.manualStatus === 'cancelled' || options.manualStatus === 'enquiry') return options.manualStatus;
  const today = options.today ?? gymToday();
  const current = [...memberships].sort((a, b) => b.end_date.localeCompare(a.end_date))[0];
  if (!current) return options.manualStatus ?? 'enquiry';
  const derived = deriveMembershipStatus({
    startDate: current.start_date,
    endDate: current.end_date,
    graceDays: current.grace_days,
    expiringSoonDays: options.expiringSoonDays,
    today,
    freezeStart: current.freeze_start,
    freezeEnd: current.freeze_end,
    onHold: current.status === 'on_hold',
    cancelled: current.status === 'cancelled',
  });
  switch (derived.status) {
    case 'active':
    case 'frozen':
    case 'upcoming':
      return 'active';
    case 'expiring_soon':
      return 'expiring_soon';
    case 'on_hold':
      return 'on_hold';
    case 'expired':
      return 'expired';
    case 'cancelled':
      return 'cancelled';
  }
}

export function membershipCycleKey(membershipId: string, endDate: string): string {
  return `${membershipId}:${endDate}`;
}

export function isMembershipSettled(outstandingMinor: number): boolean {
  return outstandingMinor <= 0;
}

export function daysOverdue(endDate: string, today = gymToday()): number {
  return Math.max(0, daysBetween(endDate, today));
}

export interface FreezeResult {
  end_date: string;
  freeze_start: string;
  freeze_end: string;
  freeze_days: number;
}

export function calculateFreeze(
  membership: Pick<Membership, 'end_date' | 'freeze_start' | 'freeze_end'>,
  plan: Pick<MembershipPlan, 'freeze_allowed' | 'max_freeze_days'>,
  freezeStart: string,
  freezeEnd: string,
): FreezeResult {
  if (!plan.freeze_allowed) throw new Error('This plan does not allow membership freezes.');
  if (freezeEnd < freezeStart) throw new Error('Freeze end date must be on or after the start date.');
  if (membership.freeze_start && membership.freeze_end) throw new Error('This membership already has a freeze recorded.');
  const freezeDays = daysBetween(freezeStart, freezeEnd) + 1;
  if (freezeDays > plan.max_freeze_days) {
    throw new Error(`Freeze cannot exceed ${plan.max_freeze_days} days for this plan.`);
  }
  return {
    end_date: addDaysToDate(membership.end_date, freezeDays),
    freeze_start: freezeStart,
    freeze_end: freezeEnd,
    freeze_days: freezeDays,
  };
}

export function calculateExtension(endDate: string, extensionDays: number): string {
  if (extensionDays <= 0) throw new Error('Extension must be at least one day.');
  if (extensionDays > 365) throw new Error('Extension cannot exceed 365 days.');
  return addDaysToDate(endDate, extensionDays);
}

export interface MembershipTotalsInput {
  priceMinor: number;
  discountMinor: number;
  taxRateBps: number;
  taxInclusive: boolean;
}

export function calculateMembershipTotals(input: MembershipTotalsInput) {
  return computeInvoiceTotals(input);
}

export function membershipStatusLabel(status: MembershipStatus): string {
  const labels: Record<MembershipStatus, string> = {
    upcoming: 'Upcoming',
    active: 'Active',
    expiring_soon: 'Expiring soon',
    frozen: 'Frozen',
    on_hold: 'On hold',
    expired: 'Expired',
    cancelled: 'Cancelled',
  };
  return labels[status];
}

export function memberStatusLabel(status: MemberStatus): string {
  const labels: Record<MemberStatus, string> = {
    enquiry: 'Enquiry',
    active: 'Active',
    expiring_soon: 'Expiring soon',
    expired: 'Expired',
    on_hold: 'On hold',
    cancelled: 'Cancelled',
  };
  return labels[status];
}
