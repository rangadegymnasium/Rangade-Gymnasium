import { ApiError } from '@/lib/api/errors';
import type { AppApi } from '@/lib/api/types';
import {
  addDaysToDate,
  daysBetween,
  formatDate,
  gymToday,
  monthKey,
  monthLabel,
  previousMonths,
} from '@/lib/dates';
import type {
  AttendanceMonthSummary,
  AttendanceRecord,
  DashboardData,
  StaffInput,
  StaffProfile,
  Task,
  TaskStatus,
} from '@/types/domain';
import {
  addAudit,
  commit,
  currentProfile,
  db,
  mapMemberListItem,
  newId,
  nowIso,
  paginate,
  requireAdmin,
  requireRole,
  requireStaffOrAdmin,
} from './helpers';
import type { DemoDb, DemoProfile } from './types';

function gymTime(date = new Date()): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

function staffForProfile(database: DemoDb, profile: DemoProfile): StaffProfile {
  const staff = database.staff.find((candidate) => candidate.id === profile.staff_id || candidate.user_id === profile.id);
  if (!staff) throw new ApiError('FORBIDDEN', 'No staff profile is linked to this account.');
  if (staff.employment_status !== 'active') throw new ApiError('FORBIDDEN', 'This staff profile is not active.');
  return staff;
}

function staffCode(database: DemoDb): string {
  const highest = database.staff.reduce((max, person) => {
    const match = /RG-ST-(\d+)/.exec(person.staff_code);
    return Math.max(max, match ? Number(match[1]) : 0);
  }, 0);
  return `RG-ST-${String(highest + 1).padStart(4, '0')}`;
}

export const demoStaffApi: AppApi['staff'] = {
  async list() {
    const database = db();
    requireAdmin(database);
    const todayDate = gymToday();
    return database.staff
      .map((person) => ({
        ...person,
        today_attendance: database.attendance.find(
          (record) => record.staff_id === person.id && record.attendance_date === todayDate,
        ) ?? null,
      }))
      .sort((a, b) => a.full_name.localeCompare(b.full_name));
  },

  async create(input: StaffInput) {
    const database = db();
    const profile = requireAdmin(database);
    if (database.staff.some((person) => person.email.toLowerCase() === input.email.toLowerCase())) {
      throw new ApiError('CONFLICT', 'A staff member with this email already exists.');
    }
    const timestamp = nowIso();
    const userId = newId();
    const staff: StaffProfile = {
      id: newId(),
      gym_id: database.gym.id,
      user_id: userId,
      staff_code: staffCode(database),
      full_name: input.full_name.trim(),
      phone: input.phone,
      email: input.email.trim(),
      designation: input.designation.trim(),
      joining_date: input.joining_date,
      employment_status: 'active',
      account_status: input.create_login ? 'invited' : 'active',
      created_at: timestamp,
    };
    database.staff.push(staff);
    if (input.create_login) {
      database.profiles.push({
        id: userId,
        gym_id: database.gym.id,
        email: input.email.trim(),
        password: 'Staff@123',
        display_name: staff.full_name,
        phone: staff.phone,
        role: 'staff',
        account_status: 'invited',
        member_id: null,
        staff_id: staff.id,
      });
    }
    addAudit(database, 'staff.created', 'staff_profile', staff.id, {
      context: { staff_code: staff.staff_code, designation: staff.designation, login_created: input.create_login },
      profile,
    });
    commit(database);
    return staff;
  },

  async update(id, input) {
    const database = db();
    const profile = requireAdmin(database);
    const staff = database.staff.find((candidate) => candidate.id === id);
    if (!staff) throw new ApiError('NOT_FOUND', 'Staff profile not found.');
    const before = { ...staff };
    staff.full_name = input.full_name.trim();
    staff.phone = input.phone;
    staff.email = input.email.trim();
    staff.designation = input.designation.trim();
    staff.joining_date = input.joining_date;
    const login = database.profiles.find((candidate) => candidate.staff_id === staff.id);
    if (login) {
      login.display_name = staff.full_name;
      login.phone = staff.phone;
      login.email = staff.email;
    }
    addAudit(database, 'staff.updated', 'staff_profile', id, { context: { before, after: staff }, profile });
    commit(database);
    return staff;
  },

  async deactivate(id, reason) {
    const database = db();
    const profile = requireAdmin(database);
    if (reason.trim().length < 5) throw new ApiError('VALIDATION', 'A reason is required to deactivate a staff account.');
    const staff = database.staff.find((candidate) => candidate.id === id);
    if (!staff) throw new ApiError('NOT_FOUND', 'Staff profile not found.');
    staff.employment_status = 'deactivated';
    staff.account_status = 'deactivated';
    const login = database.profiles.find((candidate) => candidate.staff_id === staff.id);
    if (login) login.account_status = 'deactivated';
    addAudit(database, 'staff.deactivated', 'staff_profile', id, {
      reason: reason.trim(),
      context: { staff_code: staff.staff_code },
      profile,
    });
    commit(database);
  },
};

export const demoAttendanceApi: AppApi['attendance'] = {
  async today() {
    const database = db();
    const profile = currentProfile(database);
    if (profile.role !== 'staff') return { record: null, staff: null };
    const staff = staffForProfile(database, profile);
    const record =
      database.attendance.find(
        (candidate) => candidate.staff_id === staff.id && candidate.attendance_date === gymToday(),
      ) ?? null;
    return { record, staff };
  },

  async checkIn() {
    const database = db();
    const profile = requireRole(database, ['staff']);
    const staff = staffForProfile(database, profile);
    const todayDate = gymToday();
    const existing = database.attendance.find(
      (candidate) => candidate.staff_id === staff.id && candidate.attendance_date === todayDate,
    );
    if (existing?.check_in_at && !existing.check_out_at) {
      throw new ApiError('CONFLICT', 'You are already checked in for today.');
    }
    if (existing?.check_out_at) throw new ApiError('CONFLICT', 'Today’s shift is already complete.');
    if (existing && ['leave', 'absent', 'weekly_off'].includes(existing.status)) {
      throw new ApiError('CONFLICT', 'Today is marked as leave or an off day. Contact the admin.');
    }
    const time = gymTime();
    const late = time > database.gym.settings.attendance_late_after;
    const record: AttendanceRecord = {
      id: newId(),
      gym_id: database.gym.id,
      staff_id: staff.id,
      staff_name: staff.full_name,
      staff_code: staff.staff_code,
      attendance_date: todayDate,
      check_in_at: nowIso(),
      check_out_at: null,
      status: late ? 'late' : 'present',
      worked_minutes: null,
      is_corrected: false,
      correction_note: null,
      notes: null,
    };
    database.attendance.push(record);
    addAudit(database, 'attendance.checked_in', 'attendance_record', record.id, {
      context: { check_in_at: record.check_in_at, status: record.status },
      profile,
    });
    commit(database);
    return record;
  },

  async checkOut() {
    const database = db();
    const profile = requireRole(database, ['staff']);
    const staff = staffForProfile(database, profile);
    const record = database.attendance.find(
      (candidate) =>
        candidate.staff_id === staff.id &&
        candidate.attendance_date === gymToday() &&
        candidate.check_in_at &&
        !candidate.check_out_at,
    );
    if (!record) throw new ApiError('CONFLICT', 'No active check-in was found for today.');
    const out = new Date();
    record.check_out_at = out.toISOString();
    const minutes = Math.max(0, Math.round((out.getTime() - new Date(record.check_in_at!).getTime()) / 60_000));
    record.worked_minutes = minutes;
    if (minutes < database.gym.settings.attendance_half_day_hours * 60) record.status = 'half_day';
    addAudit(database, 'attendance.checked_out', 'attendance_record', record.id, {
      context: { check_out_at: record.check_out_at, worked_minutes: minutes, status: record.status },
      profile,
    });
    commit(database);
    return record;
  },

  async history(staffId, from, to) {
    const database = db();
    const profile = currentProfile(database);
    let target = staffId;
    if (profile.role === 'staff') {
      const staff = staffForProfile(database, profile);
      if (staffId && staffId !== staff.id) throw new ApiError('FORBIDDEN', 'You can only view your own attendance.');
      target = staff.id;
    } else if (profile.role !== 'admin') {
      throw new ApiError('FORBIDDEN', 'Attendance is not available to this account.');
    }
    return database.attendance
      .filter((record) => (!target || record.staff_id === target) && (!from || record.attendance_date >= from) && (!to || record.attendance_date <= to))
      .sort((a, b) => b.attendance_date.localeCompare(a.attendance_date));
  },

  async daily(date) {
    const database = db();
    requireAdmin(database);
    return database.attendance
      .filter((record) => record.attendance_date === date)
      .sort((a, b) => (a.staff_name ?? '').localeCompare(b.staff_name ?? ''));
  },

  async monthly(month, staffId) {
    const database = db();
    requireAdmin(database);
    const [year, monthNumber] = month.split('-').map(Number);
    const totalDays = new Date(Date.UTC(year ?? 2000, monthNumber ?? 1, 0)).getUTCDate();
    const weeklyOff = database.gym.settings.weekly_off_day;
    let workingDays = 0;
    for (let day = 1; day <= totalDays; day += 1) {
      const date = new Date(Date.UTC(year ?? 2000, (monthNumber ?? 1) - 1, day));
      if (date.getUTCDay() !== weeklyOff) workingDays += 1;
    }
    return database.staff
      .filter((person) => person.employment_status !== 'deactivated' && (!staffId || person.id === staffId))
      .map((person) => {
        const records = database.attendance.filter(
          (record) => record.staff_id === person.id && record.attendance_date.startsWith(month),
        );
        const summary: AttendanceMonthSummary = {
          staff_id: person.id,
          staff_name: person.full_name,
          staff_code: person.staff_code,
          working_days: workingDays,
          present_days: records.filter((record) => ['present', 'late', 'half_day'].includes(record.status)).length,
          late_marks: records.filter((record) => record.status === 'late').length,
          half_days: records.filter((record) => record.status === 'half_day').length,
          absent_days: records.filter((record) => record.status === 'absent').length,
          leave_days: records.filter((record) => record.status === 'leave').length,
          weekly_offs: records.filter((record) => record.status === 'weekly_off').length,
          recorded_hours: Math.round((records.reduce((total, record) => total + (record.worked_minutes ?? 0), 0) / 60) * 10) / 10,
        };
        return summary;
      });
  },

  async correct(input) {
    const database = db();
    const profile = requireAdmin(database);
    if (input.reason.trim().length < 5) throw new ApiError('VALIDATION', 'A reason is required for an attendance correction.');
    const record = database.attendance.find((candidate) => candidate.id === input.attendance_id);
    if (!record) throw new ApiError('NOT_FOUND', 'Attendance record not found.');
    const before = { ...record };
    const date = record.attendance_date;
    if (input.check_in_at !== undefined) {
      record.check_in_at = input.check_in_at ? new Date(`${date}T${input.check_in_at}:00+05:30`).toISOString() : null;
    }
    if (input.check_out_at !== undefined) {
      record.check_out_at = input.check_out_at ? new Date(`${date}T${input.check_out_at}:00+05:30`).toISOString() : null;
    }
    record.status = input.status;
    if (record.check_in_at && record.check_out_at) {
      record.worked_minutes = Math.max(
        0,
        Math.round((new Date(record.check_out_at).getTime() - new Date(record.check_in_at).getTime()) / 60_000),
      );
    } else if (input.status === 'leave' || input.status === 'absent' || input.status === 'weekly_off') {
      record.worked_minutes = null;
    }
    record.is_corrected = true;
    record.correction_note = input.reason.trim();
    database.corrections.unshift({
      id: newId(),
      attendance_id: record.id,
      old_values: before as unknown as Record<string, unknown>,
      new_values: { ...record } as unknown as Record<string, unknown>,
      reason: input.reason.trim(),
      corrected_by: profile.id,
      created_at: nowIso(),
    });
    addAudit(database, 'attendance.corrected', 'attendance_record', record.id, {
      reason: input.reason.trim(),
      context: { before, after: record },
      profile,
    });
    commit(database);
    return record;
  },

  async exceptions(date) {
    const database = db();
    requireAdmin(database);
    const referenceDate = date ?? gymToday();
    return database.attendance
      .filter((record) => {
        const missedCheckout = Boolean(record.check_in_at) && !record.check_out_at && record.attendance_date < referenceDate;
        const recentCorrection = record.is_corrected && record.attendance_date >= addDaysToDate(referenceDate, -30);
        return missedCheckout || recentCorrection;
      })
      .sort((a, b) => b.attendance_date.localeCompare(a.attendance_date))
      .slice(0, 12);
  },
};

export const demoTasksApi: AppApi['tasks'] = {
  async list(filters) {
    const database = db();
    const profile = currentProfile(database);
    let rows = [...database.tasks];
    if (profile.role === 'staff') {
      rows = rows.filter((task) => task.assigned_to === profile.id);
    } else if (profile.role === 'member') {
      rows = rows.filter((task) => task.member_id === profile.member_id);
    }
    if (filters?.status && filters.status !== 'all') rows = rows.filter((task) => task.status === filters.status);
    if (filters?.member_id) rows = rows.filter((task) => task.member_id === filters.member_id);
    if (filters?.assigned_to) rows = rows.filter((task) => task.assigned_to === filters.assigned_to);
    if (filters?.task_type && filters.task_type !== 'all') rows = rows.filter((task) => task.task_type === filters.task_type);
    return rows.sort((a, b) => {
      const statusRank = (status: TaskStatus) => (status === 'open' ? 0 : status === 'in_progress' ? 1 : 2);
      return statusRank(a.status) - statusRank(b.status) || a.due_date.localeCompare(b.due_date);
    });
  },

  async create(input) {
    const database = db();
    const profile = requireStaffOrAdmin(database);
    const member = database.members.find((candidate) => candidate.id === input.member_id);
    if (!member) throw new ApiError('NOT_FOUND', 'Member record not found.');
    const assignedTo = profile.role === 'staff' ? profile.id : input.assigned_to ?? null;
    const assignee = database.profiles.find((candidate) => candidate.id === assignedTo);
    const task: Task = {
      id: newId(),
      gym_id: database.gym.id,
      member_id: member.id,
      member_name: member.full_name,
      member_code: member.member_code,
      membership_id: input.membership_id ?? null,
      assigned_to: assignedTo,
      assignee_name: assignee?.display_name,
      task_type: input.task_type,
      title: input.title.trim(),
      description: input.description?.trim() || null,
      due_date: input.due_date,
      status: 'open',
      priority: input.priority ?? 'normal',
      created_at: nowIso(),
      completed_at: null,
    };
    database.tasks.push(task);
    addAudit(database, 'task.created', 'task', task.id, {
      context: { member_id: member.id, task_type: task.task_type, assigned_to: assignedTo },
      profile,
    });
    commit(database);
    return task;
  },

  async updateStatus(id, status) {
    const database = db();
    const profile = currentProfile(database);
    const task = database.tasks.find((candidate) => candidate.id === id);
    if (!task) throw new ApiError('NOT_FOUND', 'Task not found.');
    if (profile.role === 'member') throw new ApiError('FORBIDDEN', 'Members cannot change follow-up task status.');
    if (profile.role === 'staff' && task.assigned_to !== profile.id) {
      throw new ApiError('FORBIDDEN', 'This task is not assigned to you.');
    }
    task.status = status;
    task.completed_at = status === 'completed' ? nowIso() : null;
    addAudit(database, 'task.status_changed', 'task', task.id, {
      context: { status },
      profile,
    });
    commit(database);
    return task;
  },
};

export const demoDashboardApi = {
  async get(): Promise<DashboardData> {
    const database = db();
    requireAdmin(database);
    const todayDate = gymToday();
    const currentMonth = monthKey(todayDate);
    const activeMembers = database.members.filter((member) => !member.merged_into_member_id && ['active', 'expiring_soon'].includes(member.status));
    const currentMemberships = database.memberships.filter((membership) => membership.status !== 'cancelled');
    const activeInvoices = database.invoices.filter((invoice) => invoice.status !== 'cancelled');
    const paidPayments = database.payments.filter((payment) => payment.status === 'paid');

    const feesDue = currentMemberships
      .filter((membership) => ['active', 'expiring_soon'].includes(membership.effective_status))
      .reduce((total, membership) => total + membership.outstanding_minor, 0);
    const outstanding = activeInvoices.reduce((total, invoice) => total + invoice.balance_minor, 0);
    const collectedThisMonth = paidPayments
      .filter((payment) => monthKey(payment.received_at) === currentMonth)
      .reduce((total, payment) => total + payment.amount_minor, 0);
    const newRegistrations = database.members.filter(
      (member) => !member.merged_into_member_id && member.joined_on.startsWith(currentMonth),
    ).length;
    const todayAttendance = database.attendance.filter((record) => record.attendance_date === todayDate);
    const presentToday = todayAttendance.filter((record) => record.check_in_at && ['present', 'late', 'half_day'].includes(record.status)).length;

    const trend = previousMonths(6, todayDate).map((month) => {
      const collected = paidPayments
        .filter((payment) => monthKey(payment.received_at) === month)
        .reduce((total, payment) => total + payment.amount_minor, 0);
      const billed = database.invoices
        .filter((invoice) => invoice.status !== 'cancelled' && monthKey(invoice.invoice_date) === month)
        .reduce((total, invoice) => total + invoice.total_minor, 0);
      return {
        month,
        label: monthLabel(month),
        collected_minor: collected,
        outstanding_minor: Math.max(0, billed - collected),
      };
    });

    const buckets = [
      { bucket: 'Expired', count: 0 },
      { bucket: '0–7 days', count: 0 },
      { bucket: '8–30 days', count: 0 },
      { bucket: '31–90 days', count: 0 },
      { bucket: '90+ days', count: 0 },
    ];
    for (const membership of currentMemberships) {
      const days = membership.days_remaining;
      if (membership.effective_status === 'expired' || days === null || days < 0) buckets[0]!.count += 1;
      else if (days <= 7) buckets[1]!.count += 1;
      else if (days <= 30) buckets[2]!.count += 1;
      else if (days <= 90) buckets[3]!.count += 1;
      else buckets[4]!.count += 1;
    }

    const overdue = activeInvoices
      .filter((invoice) => invoice.balance_minor > 0 && invoice.due_date < todayDate)
      .map((invoice) => {
        const member = database.members.find((candidate) => candidate.id === invoice.member_id);
        const membership = database.memberships.find((candidate) => candidate.id === invoice.membership_id);
        return {
          member_id: invoice.member_id,
          member_code: member?.member_code ?? invoice.member_code ?? '',
          member_name: invoice.member_name_snapshot,
          phone: invoice.member_phone_snapshot,
          plan_name: invoice.plan_name_snapshot,
          end_date: invoice.service_period_end,
          outstanding_minor: invoice.balance_minor,
          days_overdue: daysBetween(invoice.due_date, todayDate),
          membership_status: membership?.effective_status,
        };
      })
      .sort((a, b) => b.days_overdue - a.days_overdue)
      .slice(0, 8);

    const recentRegistrations = [...database.members]
      .filter((member) => !member.merged_into_member_id)
      .sort((a, b) => b.joined_on.localeCompare(a.joined_on))
      .slice(0, 5)
      .map((member) => mapMemberListItem(database, member));

    return {
      totals: {
        total_members: database.members.filter((member) => !member.merged_into_member_id && member.status !== 'cancelled').length,
        active_members: activeMembers.length,
        expiring_memberships: currentMemberships.filter((membership) => membership.effective_status === 'expiring_soon').length,
        expired_memberships: currentMemberships.filter((membership) => membership.effective_status === 'expired').length,
        fees_due_minor: feesDue,
        outstanding_minor: outstanding,
        collected_this_month_minor: collectedThisMonth,
        new_registrations_this_month: newRegistrations,
        staff_present_today: presentToday,
        staff_total: database.staff.filter((person) => person.employment_status === 'active').length,
      },
      collection_trend: trend,
      expiry_breakdown: buckets,
      overdue_members: overdue,
      recent_registrations: recentRegistrations,
      recent_payments: [...paidPayments].sort((a, b) => b.received_at.localeCompare(a.received_at)).slice(0, 5),
      failed_notifications: database.outbox
        .filter((item) => item.status === 'failed')
        .sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at))
        .slice(0, 5),
      pending_follow_ups: database.tasks
        .filter((task) => ['open', 'in_progress'].includes(task.status))
        .sort((a, b) => a.due_date.localeCompare(b.due_date))
        .slice(0, 6),
      attendance_exceptions: database.attendance
        .filter((record) => (record.check_in_at && !record.check_out_at && record.attendance_date < todayDate) || record.is_corrected)
        .sort((a, b) => b.attendance_date.localeCompare(a.attendance_date))
        .slice(0, 6),
    };
  },
};

export function formatDashboardDate(date: string): string {
  return formatDate(date);
}

export function dashboardPagination<T>(rows: T[], page = 1) {
  return paginate(rows, page, 10);
}
