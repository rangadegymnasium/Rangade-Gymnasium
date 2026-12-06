import { ApiError } from '@/lib/api/errors';
import type { AdjustmentFilters, AppApi, PrivacyRequestFilters, SecurityEventFilters } from '@/lib/api/types';
import { addDaysToDate, financialYearFor, gymToday } from '@/lib/dates';
import type {
  AttendanceCorrectionEntry,
  AttendanceManualInput,
  PausedMember,
  AttendanceRecord,
  AttendanceSettings,
  InvoiceAdjustment,
  InvoiceAdjustmentInput,
  MemberNote,
  MemberNoteCategory,
  Payment,
  PaymentReviewItem,
  PrivacyRequest,
  PrivacyRequestType,
  RolePermissions,
  StaffMemberSummary,
} from '@/types/domain';
import {
  addAudit,
  commit,
  currentMembershipFor,
  currentProfile,
  db,
  hasHealthAccess,
  newId,
  nowIso,
  requireAdmin,
  requireMember,
  requireStaffOrAdmin,
} from './helpers';
import type { DemoDb } from './types';
import { LOGIN_EMAIL_DOMAIN, loginEmailForMobile, normaliseMobile, passwordProblem } from '@/lib/login-id';

const NOTE_CATEGORIES: MemberNoteCategory[] = ['general', 'front_desk', 'follow_up', 'locker', 'other'];
const PRIVACY_TYPES: PrivacyRequestType[] = ['access', 'correction', 'deletion', 'consent_withdrawal', 'grievance', 'other'];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function requireReason(reason: string | undefined | null, message: string): string {
  const trimmed = (reason ?? '').trim();
  if (trimmed.length < 5) throw new ApiError('VALIDATION', message);
  return trimmed;
}

function memberOrThrow(database: DemoDb, memberId: string) {
  const member = database.members.find((candidate) => candidate.id === memberId && !candidate.merged_into_member_id);
  if (!member) throw new ApiError('NOT_FOUND', 'Member record not found.');
  return member;
}

// ---------------------------------------------------------------------------
// Mobile-number logins created by the admin (lib/login-id.ts)
// ---------------------------------------------------------------------------
/** Validates mobile + password for a new login; returns the new user id. */
export function demoCreateMobileLogin(database: ReturnType<typeof db>, phone: string, password: string): string {
  const mobile = normaliseMobile(phone);
  if (!mobile) throw new ApiError('VALIDATION', 'Enter a valid 10-digit mobile number for the login.');
  const problem = passwordProblem(password);
  if (problem) throw new ApiError('VALIDATION', problem);
  const email = loginEmailForMobile(mobile);
  if (database.profiles.some((candidate) => candidate.email.toLowerCase() === email)) {
    throw new ApiError('CONFLICT', 'This mobile number already has a login. Use another number or reset that login’s password.');
  }
  return newId();
}

/**
 * Member login (owner decision 2026-12-05): the password defaults to the member's registered mobile number,
 * which is accepted even though it is digits only; any other password follows the normal rule. Family members
 * sharing a mobile get `<mobile>-<member id prefix>@…` as their internal login address.
 */
export function demoCreateMemberLogin(
  database: ReturnType<typeof db>, phone: string, password: string | undefined, memberId: string,
): { userId: string; email: string; password: string } {
  const mobile = normaliseMobile(phone);
  if (!mobile) throw new ApiError('VALIDATION', 'Enter a valid 10-digit mobile number for the login.');
  const finalPassword = password ? password : mobile;
  const problem = finalPassword === mobile ? null : passwordProblem(finalPassword);
  if (problem) throw new ApiError('VALIDATION', problem);
  const taken = (email: string) => database.profiles.some((candidate) => candidate.email.toLowerCase() === email);
  let email = loginEmailForMobile(mobile);
  if (taken(email)) email = `${mobile}-${memberId.slice(0, 8).toLowerCase()}@${LOGIN_EMAIL_DOMAIN}`;
  if (taken(email)) throw new ApiError('CONFLICT', 'This member already has a login. Reset its password instead.');
  return { userId: newId(), email, password: finalPassword };
}

function demoSetLoginPassword(userId: string, password: string | undefined, role: 'member' | 'staff'): void {
  const database = db();
  const profile = requireAdmin(database);
  let next = password ?? '';
  if (role === 'member') {
    const member = database.members.find((candidate) => candidate.auth_user_id === userId);
    const mobile = normaliseMobile(member?.phone);
    if (!password) {
      if (!mobile) throw new ApiError('VALIDATION', 'This member has no valid 10-digit mobile number on record. Set a custom password instead.');
      next = mobile;
    } else if (password !== mobile) {
      const problem = passwordProblem(password);
      if (problem) throw new ApiError('VALIDATION', problem);
    }
  } else {
    const problem = passwordProblem(next);
    if (problem) throw new ApiError('VALIDATION', problem);
  }
  const target = database.profiles.find((candidate) => candidate.id === userId && candidate.role === role);
  if (!target) throw new ApiError('NOT_FOUND', 'Member or staff login not found.');
  target.password = next;
  addAudit(database, 'account.password_set_by_admin', 'profile', target.id, { context: { role, reset_to_mobile: role === 'member' && !password }, profile });
  commit(database);
}

// ---------------------------------------------------------------------------
// Members: notes and staff-safe summary
// ---------------------------------------------------------------------------
export const demoMemberExtras: Pick<AppApi['members'], 'notes' | 'addNote' | 'archiveNote' | 'staffSummary' | 'createLogin' | 'setLoginPassword'> = {
  async createLogin(memberId, password) {
    const database = db();
    const profile = requireAdmin(database);
    const member = memberOrThrow(database, memberId);
    if (member.auth_user_id) throw new ApiError('CONFLICT', 'This member already has a login. Reset its password instead.');
    const login = demoCreateMemberLogin(database, member.phone, password, member.id);
    const userId = login.userId;
    database.profiles.push({
      id: userId, gym_id: database.gym.id, email: login.email, password: login.password,
      display_name: member.full_name, phone: member.phone, role: 'member', account_status: 'active', member_id: member.id, staff_id: null,
    });
    member.auth_user_id = userId;
    member.updated_at = nowIso();
    addAudit(database, 'account.login_created', 'member', member.id, { context: { user_id: userId }, profile });
    commit(database);
    return { member_id: member.id, user_id: userId };
  },
  async setLoginPassword(userId, password) {
    demoSetLoginPassword(userId, password, 'member');
  },

  async notes(memberId, includeArchived = false) {
    const database = db();
    requireStaffOrAdmin(database);
    memberOrThrow(database, memberId);
    return database.member_notes
      .filter((note) => note.member_id === memberId && (includeArchived || !note.archived_at))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  },

  async addNote(memberId, body, category = 'general') {
    const database = db();
    const profile = requireStaffOrAdmin(database);
    memberOrThrow(database, memberId);
    const text = body.trim();
    if (text.length < 2 || text.length > 1000) throw new ApiError('VALIDATION', 'Notes must be between 2 and 1000 characters.');
    if (!NOTE_CATEGORIES.includes(category)) throw new ApiError('VALIDATION', 'Choose a valid note category.');
    const note: MemberNote = {
      id: newId(), gym_id: database.gym.id, member_id: memberId, category, body: text,
      created_by: profile.id, created_by_name: profile.display_name, created_at: nowIso(),
      archived_at: null, archived_by: null, archive_reason: null,
    };
    database.member_notes.unshift(note);
    addAudit(database, 'member.note_added', 'member', memberId, { context: { note_id: note.id, category }, profile });
    commit(database);
    return note;
  },

  async archiveNote(noteId, reason) {
    const database = db();
    const profile = requireStaffOrAdmin(database);
    const note = database.member_notes.find((candidate) => candidate.id === noteId);
    if (!note) throw new ApiError('NOT_FOUND', 'Note not found.');
    if (profile.role !== 'admin' && note.created_by !== profile.id) {
      throw new ApiError('FORBIDDEN', 'Only the author or an administrator can archive this note.');
    }
    if (note.archived_at) throw new ApiError('CONFLICT', 'This note is already archived.');
    note.archived_at = nowIso();
    note.archived_by = profile.id;
    note.archive_reason = reason?.trim() || null;
    addAudit(database, 'member.note_archived', 'member', note.member_id, { reason: reason ?? null, context: { note_id: note.id }, profile });
    commit(database);
    return note;
  },

  async staffSummary(memberId) {
    const database = db();
    requireStaffOrAdmin(database);
    const member = memberOrThrow(database, memberId);
    const membership = currentMembershipFor(database, memberId);
    const summary: StaffMemberSummary = {
      id: member.id,
      member_code: member.member_code,
      full_name: member.full_name,
      phone: member.phone,
      email: member.email,
      photo_url: member.photo_url,
      status: member.status,
      joined_on: member.joined_on,
      emergency_contact_name: member.emergency_contact_name,
      emergency_contact_phone: member.emergency_contact_phone,
      preferred_channel: member.preferred_channel,
      current_membership: membership
        ? {
            id: membership.id,
            plan_name: membership.plan_name ?? '',
            start_date: membership.start_date,
            end_date: membership.end_date,
            status: membership.effective_status ?? membership.status,
            freeze_start: membership.freeze_start,
            freeze_end: membership.freeze_end,
          }
        : null,
      open_tasks: database.tasks.filter((task) => task.member_id === memberId && ['open', 'in_progress', 'escalated'].includes(task.status)).length,
      notes: database.member_notes.filter((note) => note.member_id === memberId && !note.archived_at).slice(0, 20),
    };
    return summary;
  },
};

// ---------------------------------------------------------------------------
// Health access log
// ---------------------------------------------------------------------------
function healthDeclarationForReview(database: DemoDb, declarationId: string) {
  const declaration = database.health.find((candidate) => candidate.id === declarationId);
  if (!declaration) throw new ApiError('NOT_FOUND', 'Health declaration not found.');
  return declaration;
}

export const demoHealthExtras: Pick<AppApi['health'], 'accessLog' | 'flagForReview' | 'markReviewed'> = {
  async flagForReview(declarationId, reason) {
    const database = db();
    const profile = requireStaffOrAdmin(database);
    if (!hasHealthAccess(profile)) throw new ApiError('FORBIDDEN', 'You do not have permission to review health information.');
    const text = requireReason(reason, 'Give a reason of at least 5 characters.');
    const declaration = healthDeclarationForReview(database, declarationId);
    Object.assign(declaration, {
      requires_owner_review: true, flag_reason: text, flagged_at: nowIso(),
      reviewed_by: null, reviewed_by_name: null, reviewed_at: null, review_note: null,
    });
    addAudit(database, 'health_declaration.flagged', 'health_declaration', declaration.id, { reason: text, profile });
    commit(database);
  },

  async markReviewed(declarationId, note) {
    const database = db();
    const profile = requireAdmin(database);
    if (!hasHealthAccess(profile)) throw new ApiError('FORBIDDEN', 'You do not have permission to review health information.');
    const declaration = healthDeclarationForReview(database, declarationId);
    Object.assign(declaration, {
      requires_owner_review: false, reviewed_by: profile.id, reviewed_by_name: profile.display_name,
      reviewed_at: nowIso(), review_note: note?.trim() || null,
    });
    addAudit(database, 'health_declaration.reviewed', 'health_declaration', declaration.id, { reason: note?.trim() || undefined, profile });
    commit(database);
  },

  async accessLog(memberId) {
    const database = db();
    const profile = requireAdmin(database);
    if (!hasHealthAccess(profile)) throw new ApiError('FORBIDDEN', 'Health access is required to view the health access log.');
    return database.health_access_log.filter((entry) => !memberId || entry.member_id === memberId).slice(0, 500);
  },
};

// ---------------------------------------------------------------------------
// Privacy requests
// ---------------------------------------------------------------------------
function insertPrivacyRequest(database: DemoDb, memberId: string, type: PrivacyRequestType, details: string, source: PrivacyRequest['source']): PrivacyRequest {
  const profile = currentProfile(database);
  const member = memberOrThrow(database, memberId);
  if (!PRIVACY_TYPES.includes(type)) throw new ApiError('VALIDATION', 'Choose a request type.');
  const text = details.trim();
  if (text.length < 5 || text.length > 2000) throw new ApiError('VALIDATION', 'Describe the request in 5 to 2000 characters.');
  if (database.privacy_requests.some((request) => request.member_id === memberId && request.request_type === type && ['open', 'in_progress'].includes(request.status))) {
    throw new ApiError('CONFLICT', 'A request of this type is already open.');
  }
  const request: PrivacyRequest = {
    id: newId(), gym_id: database.gym.id, member_id: memberId, member_name: member.full_name, member_code: member.member_code,
    request_type: type, details: text, status: 'open', source, submitted_at: nowIso(), due_by: addDaysToDate(gymToday(), 30),
    resolved_at: null, resolved_by_name: null, resolution_note: null,
  };
  database.privacy_requests.unshift(request);
  database.tasks.unshift({
    id: newId(), gym_id: database.gym.id, member_id: memberId, member_name: member.full_name, member_code: member.member_code,
    membership_id: null, assigned_to: null, task_type: 'general',
    title: `Privacy request: ${type.replaceAll('_', ' ')}`,
    description: `Respond by ${request.due_by}. Review in Settings > Privacy requests.`,
    due_date: request.due_by, status: 'open', priority: 'high', created_at: nowIso(), completed_at: null,
  });
  addAudit(database, 'privacy.request_submitted', 'privacy_request', request.id, { context: { member_id: memberId, type, source }, profile });
  return request;
}

export const demoPrivacyApi: AppApi['privacy'] = {
  async list(filters: PrivacyRequestFilters = {}) {
    const database = db();
    requireAdmin(database);
    const status = filters.status ?? 'all';
    return database.privacy_requests.filter((request) =>
      (status === 'all' || request.status === status || (status === 'pending' && ['open', 'in_progress'].includes(request.status)))
      && (!filters.member_id || request.member_id === filters.member_id));
  },

  async create(memberId, type, details) {
    const database = db();
    requireAdmin(database);
    const request = insertPrivacyRequest(database, memberId, type, details, 'admin');
    commit(database);
    return request;
  },

  async resolve(id, status, note) {
    const database = db();
    const profile = requireAdmin(database);
    if (!['in_progress', 'completed', 'rejected'].includes(status)) throw new ApiError('VALIDATION', 'Choose in progress, completed or rejected.');
    if (status !== 'in_progress') requireReason(note, 'Record what was done in at least 5 characters.');
    const request = database.privacy_requests.find((candidate) => candidate.id === id);
    if (!request) throw new ApiError('NOT_FOUND', 'Privacy request not found.');
    if (['completed', 'rejected'].includes(request.status)) throw new ApiError('CONFLICT', 'This request is already closed.');
    request.status = status;
    request.resolution_note = note.trim() || request.resolution_note;
    request.resolved_at = status === 'in_progress' ? null : nowIso();
    request.resolved_by_name = status === 'in_progress' ? null : profile.display_name;
    addAudit(database, `privacy.request_${status}`, 'privacy_request', id, { reason: note, context: { member_id: request.member_id, type: request.request_type }, profile });
    commit(database);
    return request;
  },
};

export const demoPortalPrivacy: Pick<AppApi['memberPortal'], 'privacyRequests' | 'submitPrivacyRequest'> = {
  async privacyRequests() {
    const database = db();
    const { member } = requireMember(database);
    return database.privacy_requests.filter((request) => request.member_id === member.id);
  },
  async submitPrivacyRequest(type, details) {
    const database = db();
    const { member } = requireMember(database);
    const request = insertPrivacyRequest(database, member.id, type, details, 'member_portal');
    commit(database);
    return request;
  },
};

// ---------------------------------------------------------------------------
// Payments: dispute review
// ---------------------------------------------------------------------------
function paymentOrThrow(database: DemoDb, id: string): Payment {
  const payment = database.payments.find((candidate) => candidate.id === id);
  if (!payment) throw new ApiError('NOT_FOUND', 'Payment not found.');
  return payment;
}

export function demoPaymentExtras(reverse: AppApi['payments']['reverse']): Pick<AppApi['payments'], 'flagDispute' | 'resolveDispute' | 'reviewQueue'> {
  return {
    async flagDispute(id, reason) {
      const database = db();
      const profile = requireAdmin(database);
      const text = requireReason(reason, 'Describe the dispute in at least 5 characters.');
      const payment = paymentOrThrow(database, id);
      if (payment.status !== 'paid') throw new ApiError('CONFLICT', 'Only a completed payment can be flagged for review.');
      if (payment.dispute_status === 'open') throw new ApiError('CONFLICT', 'This payment is already under review.');
      payment.dispute_status = 'open';
      payment.dispute_reason = text;
      payment.dispute_flagged_at = nowIso();
      payment.dispute_resolved_at = null;
      payment.dispute_resolution_note = null;
      addAudit(database, 'payment.dispute_flagged', 'payment', id, { reason: text, context: { amount_minor: payment.amount_minor, receipt_no: payment.receipt_no }, profile });
      commit(database);
      return payment;
    },

    async resolveDispute(id, resolution, note) {
      const database = db();
      const profile = requireAdmin(database);
      if (!['upheld', 'reversed'].includes(resolution)) throw new ApiError('VALIDATION', 'Resolution must be upheld or reversed.');
      const text = requireReason(note, 'A resolution note of at least 5 characters is required.');
      const payment = paymentOrThrow(database, id);
      if (payment.dispute_status !== 'open') throw new ApiError('CONFLICT', 'This payment has no open dispute.');
      if (resolution === 'reversed') await reverse(id, `Dispute resolved: ${text}`);
      const fresh = db();
      const updated = paymentOrThrow(fresh, id);
      updated.dispute_status = resolution === 'reversed' ? 'resolved_reversed' : 'resolved_upheld';
      updated.dispute_resolved_at = nowIso();
      updated.dispute_resolution_note = text;
      addAudit(fresh, 'payment.dispute_resolved', 'payment', id, { reason: text, context: { resolution }, profile });
      commit(fresh);
      return updated;
    },

    async reviewQueue() {
      const database = db();
      requireAdmin(database);
      const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
      return database.payments
        .map((payment) => {
          const invoice = database.invoices.find((candidate) => candidate.id === payment.invoice_id);
          const balance = invoice?.balance_minor ?? 0;
          const disputed = payment.dispute_status === 'open' || payment.status === 'disputed';
          const reversed = payment.status === 'reversed' && payment.reversed_at && new Date(payment.reversed_at).getTime() > cutoff && balance > 0;
          if (!disputed && !reversed) return null;
          const item: PaymentReviewItem = {
            ...payment,
            invoice_no: invoice?.invoice_no,
            review_kind: reversed ? 'reversed' : 'disputed',
            invoice_balance_minor: balance,
          };
          return item;
        })
        .filter((item): item is PaymentReviewItem => item !== null);
    },
  };
}

// ---------------------------------------------------------------------------
// Invoices: credit / debit notes and cancellations
// ---------------------------------------------------------------------------
export function demoInvoiceExtras(cancel: AppApi['invoices']['cancel']): Pick<AppApi['invoices'], 'adjustments' | 'createAdjustment' | 'adjustmentsList'> {
  async function list(filters: AdjustmentFilters = {}): Promise<InvoiceAdjustment[]> {
    const database = db();
    requireAdmin(database);
    return database.adjustments
      .filter((adjustment) =>
        (!filters.invoice_id || adjustment.invoice_id === filters.invoice_id)
        && (!filters.member_id || adjustment.member_id === filters.member_id)
        && (!filters.type || filters.type === 'all' || adjustment.adjustment_type === filters.type)
        && (!filters.from || adjustment.created_at.slice(0, 10) >= filters.from)
        && (!filters.to || adjustment.created_at.slice(0, 10) <= filters.to))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  return {
    adjustments: (invoiceId) => list({ invoice_id: invoiceId }),
    adjustmentsList: list,
    async createAdjustment(input: InvoiceAdjustmentInput) {
      const database = db();
      const profile = requireAdmin(database);
      const reason = requireReason(input.reason, 'Give a reason of at least 5 characters for the adjustment.');
      const invoice = database.invoices.find((candidate) => candidate.id === input.invoice_id);
      if (!invoice) throw new ApiError('NOT_FOUND', 'Invoice not found.');
      if (invoice.status !== 'finalised') throw new ApiError('CONFLICT', 'Only a finalised invoice can be adjusted.');
      const member = database.members.find((candidate) => candidate.id === invoice.member_id);

      if (input.adjustment_type === 'cancellation') {
        const before = invoice.balance_minor;
        await cancel(invoice.id, reason);
        const fresh = db();
        const adjustment: InvoiceAdjustment = {
          id: newId(), gym_id: fresh.gym.id, invoice_id: invoice.id, invoice_no: invoice.invoice_no,
          member_id: invoice.member_id, member_name: member?.full_name, member_code: member?.member_code,
          adjustment_type: 'cancellation', adjustment_no: null,
          amount_minor: Math.max(1, invoice.total_minor + (invoice.debit_minor ?? 0) - (invoice.credit_minor ?? 0)),
          reason, balance_before_minor: before, balance_after_minor: 0,
          created_by: profile.id, created_by_name: profile.display_name, created_at: nowIso(),
        };
        fresh.adjustments.unshift(adjustment);
        commit(fresh);
        return adjustment;
      }

      if (!Number.isSafeInteger(input.amount_minor) || input.amount_minor <= 0) {
        throw new ApiError('VALIDATION', 'Adjustment amount must be greater than zero.');
      }
      const net = invoice.total_minor + (invoice.debit_minor ?? 0) - (invoice.credit_minor ?? 0);
      if (input.adjustment_type === 'credit_note' && input.amount_minor > net) {
        throw new ApiError('VALIDATION', 'A credit note cannot exceed the invoice value after earlier adjustments.');
      }
      if (input.adjustment_type === 'debit_note' && input.amount_minor > invoice.total_minor * 10) {
        throw new ApiError('VALIDATION', 'The debit note amount is not plausible for this invoice.');
      }
      const counterKey = input.adjustment_type === 'credit_note' ? 'credit_note' : 'debit_note';
      const fy = financialYearFor(gymToday());
      const counters = (database.counters[counterKey] ??= {});
      counters[fy] = (counters[fy] ?? 0) + 1;
      const number = `${database.gym.invoice_prefix}/${counterKey === 'credit_note' ? 'CN' : 'DN'}/${fy}/${String(counters[fy]).padStart(5, '0')}`;
      const before = invoice.balance_minor;
      const adjustment: InvoiceAdjustment = {
        id: newId(), gym_id: database.gym.id, invoice_id: invoice.id, invoice_no: invoice.invoice_no,
        member_id: invoice.member_id, member_name: member?.full_name, member_code: member?.member_code,
        adjustment_type: input.adjustment_type, adjustment_no: number, amount_minor: input.amount_minor,
        reason, balance_before_minor: before, balance_after_minor: null,
        created_by: profile.id, created_by_name: profile.display_name, created_at: nowIso(),
      };
      database.adjustments.unshift(adjustment);
      commit(database);
      adjustment.balance_after_minor = invoice.balance_minor;
      adjustment.refund_due_minor = invoice.refund_due_minor ?? 0;
      if (invoice.balance_minor === 0) {
        for (const item of database.outbox) {
          if (item.membership_id === invoice.membership_id && item.status === 'scheduled'
              && ['membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue'].includes(item.category)) {
            item.status = 'cancelled';
            item.cancelled_at = nowIso();
            item.cancel_reason = 'Invoice balance settled by credit note.';
          }
        }
      }
      addAudit(database, 'invoice.adjusted', 'invoice', invoice.id, {
        reason,
        context: { adjustment_no: number, type: input.adjustment_type, amount_minor: input.amount_minor, balance_before_minor: before, balance_after_minor: invoice.balance_minor },
        profile,
      });
      commit(database);
      return adjustment;
    },
  };
}

// ---------------------------------------------------------------------------
// Staff accounts
// ---------------------------------------------------------------------------
const PERMISSION_KEYS: Array<keyof RolePermissions> = ['health_access', 'export_reports', 'manage_payments', 'reverse_payments', 'manage_staff', 'manage_settings', 'manage_roles', 'manage_coupons', 'send_whatsapp', 'import_data', 'verify_upi_payments', 'manage_timetable'];

export const demoStaffExtras: Pick<AppApi['staff'], 'setAccountStatus' | 'updatePermissions' | 'revokeSessions' | 'setLoginPassword'> = {
  async setLoginPassword(userId, password) {
    demoSetLoginPassword(userId, password, 'staff');
  },

  async setAccountStatus(userId, status, reason) {
    const database = db();
    const profile = requireAdmin(database);
    const text = requireReason(reason, 'Give a reason of at least 5 characters.');
    const target = database.profiles.find((candidate) => candidate.id === userId);
    if (!target) throw new ApiError('NOT_FOUND', 'Account not found.');
    if (status !== 'active' && target.id === profile.id) throw new ApiError('CONFLICT', 'You cannot suspend or deactivate your own account.');
    if (status !== 'active' && target.role === 'admin'
        && !database.profiles.some((candidate) => candidate.role === 'admin' && candidate.account_status === 'active' && candidate.id !== target.id)) {
      throw new ApiError('CONFLICT', 'At least one active administrator must remain.');
    }
    const previous = target.account_status;
    target.account_status = status;
    const staff = database.staff.find((candidate) => candidate.id === target.staff_id);
    if (staff) staff.employment_status = status;
    database.security_events.unshift({
      id: newId(), event_type: 'account_status_changed', user_id: target.id, display_name: target.display_name,
      email: target.email, reason: text, context: { old_status: previous, new_status: status }, created_at: nowIso(),
    });
    addAudit(database, `account.${status}`, 'profile', target.id, { reason: text, context: { role: target.role }, profile });
    if (status !== 'active' && database.session_email?.toLowerCase() === target.email.toLowerCase()) database.session_email = null;
    commit(database);
    return { user_id: target.id, account_status: status, role: target.role, sessions_revoked: status !== 'active' };
  },

  async updatePermissions(userId, permissions, reason) {
    const database = db();
    const profile = requireAdmin(database);
    const reasonText = reason === undefined ? undefined : requireReason(reason, 'Give a reason of at least 5 characters for this permission change.');
    const target = database.profiles.find((candidate) => candidate.id === userId);
    if (!target) throw new ApiError('NOT_FOUND', 'Account not found.');
    if (target.role === 'member') throw new ApiError('VALIDATION', 'Member accounts do not have staff permissions.');
    for (const key of Object.keys(permissions)) {
      if (!PERMISSION_KEYS.includes(key as keyof RolePermissions)) throw new ApiError('VALIDATION', `Unknown permission: ${key}`);
    }
    if (target.role === 'staff' && (permissions.manage_roles || permissions.manage_settings)) {
      throw new ApiError('VALIDATION', 'Staff accounts cannot manage roles or settings.');
    }
    const before = { ...(target.permissions ?? {}) };
    target.permissions = { ...(target.permissions ?? {}), ...permissions };
    addAudit(database, 'role.changed', 'user_role', target.id, { context: { old_permissions: before, new_permissions: target.permissions }, profile });
    if (reasonText) {
      addAudit(database, 'account.permissions_updated', 'profile', target.id, {
        reason: reasonText, context: { before, after: target.permissions }, profile,
      });
    }
    commit(database);
    return { user_id: target.id, permissions: target.permissions };
  },

  async revokeSessions(userId) {
    const database = db();
    const profile = requireAdmin(database);
    const target = database.profiles.find((candidate) => candidate.id === userId);
    if (!target) throw new ApiError('NOT_FOUND', 'Account not found.');
    database.security_events.unshift({
      id: newId(), event_type: 'sessions_revoked', user_id: target.id, display_name: target.display_name,
      email: target.email, reason: null, context: null, created_at: nowIso(),
    });
    addAudit(database, 'account.sessions_revoked', 'profile', target.id, { profile });
    commit(database);
    return { user_id: target.id, sessions_revoked: true };
  },
};

// ---------------------------------------------------------------------------
// Attendance settings and manual entries
// ---------------------------------------------------------------------------
export const demoAttendanceExtras: Pick<AppApi['attendance'], 'settings' | 'saveSettings' | 'createManual' | 'corrections'> = {
  async corrections(attendanceId) {
    const database = db();
    const profile = requireStaffOrAdmin(database);
    const record = database.attendance.find((candidate) => candidate.id === attendanceId);
    if (!record) throw new ApiError('NOT_FOUND', 'Attendance record not found.');
    if (profile.role === 'staff' && record.staff_id !== profile.staff_id) {
      throw new ApiError('FORBIDDEN', 'You can only view corrections to your own attendance.');
    }
    return database.corrections
      .filter((entry) => entry.attendance_id === attendanceId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((entry): AttendanceCorrectionEntry => ({
        id: entry.id, attendance_id: entry.attendance_id,
        old_values: entry.old_values as Partial<AttendanceRecord>, new_values: entry.new_values as Partial<AttendanceRecord>,
        reason: entry.reason, corrected_by: entry.corrected_by,
        corrected_by_name: database.profiles.find((candidate) => candidate.id === entry.corrected_by)?.display_name ?? null,
        approved_by: entry.corrected_by, created_at: entry.created_at,
      }));
  },

  async settings() {
    const database = db();
    requireStaffOrAdmin(database);
    return { ...database.attendance_settings };
  },

  async saveSettings(input: Partial<AttendanceSettings>) {
    const database = db();
    const profile = requireAdmin(database);
    const next = { ...database.attendance_settings };
    for (const key of ['shift_start', 'late_after'] as const) {
      if (input[key] !== undefined) {
        if (!TIME_RE.test(input[key] ?? '')) throw new ApiError('VALIDATION', 'Times must be in HH:MM format.');
        next[key] = input[key]!;
      }
    }
    for (const key of ['second_shift_start', 'second_shift_late_after'] as const) {
      if (input[key] !== undefined) {
        if (input[key] && !TIME_RE.test(input[key]!)) throw new ApiError('VALIDATION', 'Times must be in HH:MM format.');
        next[key] = input[key] || null;
      }
    }
    if (input.split_shifts_enabled !== undefined) next.split_shifts_enabled = Boolean(input.split_shifts_enabled);
    if (input.half_day_hours !== undefined) {
      if (!(input.half_day_hours >= 1 && input.half_day_hours <= 12)) throw new ApiError('VALIDATION', 'Half-day hours must be between 1 and 12.');
      next.half_day_hours = input.half_day_hours;
    }
    if (input.weekly_off_day !== undefined) {
      if (!Number.isInteger(input.weekly_off_day) || input.weekly_off_day < -1 || input.weekly_off_day > 6) {
        throw new ApiError('VALIDATION', 'Weekly off must be a weekday (0 = Sunday) or -1 for none.');
      }
      next.weekly_off_day = input.weekly_off_day;
    }
    const before = database.attendance_settings;
    database.attendance_settings = next;
    database.gym.settings.attendance_late_after = next.late_after;
    database.gym.settings.attendance_half_day_hours = next.half_day_hours;
    database.gym.settings.weekly_off_day = next.weekly_off_day;
    database.gym.settings.split_shifts_enabled = next.split_shifts_enabled;
    addAudit(database, 'settings.attendance_updated', 'gym', database.gym.id, { context: { before, after: next }, profile });
    commit(database);
    return { ...next };
  },

  async createManual(input: AttendanceManualInput) {
    const database = db();
    const profile = requireAdmin(database);
    const reason = requireReason(input.reason, 'A reason is required for a manual attendance entry.');
    const staff = database.staff.find((candidate) => candidate.id === input.staff_id);
    if (!staff) throw new ApiError('NOT_FOUND', 'Staff profile not found.');
    if (!input.attendance_date || input.attendance_date > gymToday()) throw new ApiError('VALIDATION', 'Manual entries cannot be made for future dates.');
    if (input.attendance_date < staff.joining_date) throw new ApiError('VALIDATION', 'The date is before the staff joining date.');
    const sameDay = database.attendance.filter((record) => record.staff_id === staff.id && record.attendance_date === input.attendance_date);
    const offDay = ['leave', 'absent', 'weekly_off'].includes(input.status);
    if (offDay && sameDay.length) throw new ApiError('CONFLICT', 'Attendance already exists for this date. Correct the existing record instead.');
    if (!offDay && sameDay.some((record) => ['leave', 'absent', 'weekly_off'].includes(record.status))) {
      throw new ApiError('CONFLICT', 'This date is marked as leave or off. Correct that record instead.');
    }
    if (sameDay.length >= 2) throw new ApiError('CONFLICT', 'This date already has two shifts recorded.');
    let checkIn: string | null = null;
    let checkOut: string | null = null;
    if (!offDay) {
      if (!input.check_in_at || !TIME_RE.test(input.check_in_at)) throw new ApiError('VALIDATION', 'Check-in time is required (HH:MM).');
      checkIn = new Date(`${input.attendance_date}T${input.check_in_at}:00+05:30`).toISOString();
      if (input.check_out_at) {
        if (!TIME_RE.test(input.check_out_at)) throw new ApiError('VALIDATION', 'Enter times as HH:MM.');
        checkOut = new Date(`${input.attendance_date}T${input.check_out_at}:00+05:30`).toISOString();
        if (checkOut < checkIn) throw new ApiError('VALIDATION', 'Check-out must be after check-in.');
      }
    }
    const record: AttendanceRecord = {
      id: newId(), gym_id: database.gym.id, staff_id: staff.id, staff_name: staff.full_name, staff_code: staff.staff_code,
      attendance_date: input.attendance_date, check_in_at: checkIn, check_out_at: checkOut, status: input.status,
      worked_minutes: checkIn && checkOut ? Math.round((new Date(checkOut).getTime() - new Date(checkIn).getTime()) / 60_000) : null,
      is_corrected: true, correction_note: reason, notes: null, shift_no: sameDay.length + 1, late_minutes: 0,
    };
    database.attendance.push(record);
    database.corrections.unshift({
      id: newId(), attendance_id: record.id, old_values: {}, new_values: { ...record } as unknown as Record<string, unknown>,
      reason, corrected_by: profile.id, created_at: nowIso(),
    });
    addAudit(database, 'attendance.manual_entry', 'attendance_record', record.id, { reason, profile });
    commit(database);
    return record;
  },
};

// ---------------------------------------------------------------------------
// Settings / notifications
// ---------------------------------------------------------------------------
export const demoSettingsExtras: Pick<AppApi['settings'], 'securityEvents'> = {
  async securityEvents(filters: SecurityEventFilters = {}) {
    const database = db();
    requireAdmin(database);
    const type = filters.event_type ?? 'all';
    return database.security_events
      .filter((event) => type === 'all' || event.event_type === type)
      .slice(0, Math.min(500, Math.max(1, filters.limit ?? 100)));
  },
};

function pausedBy(database: DemoDb, memberId: string): { paused_by: string | null; paused_by_name: string | null; paused_at: string } {
  const entry = database.audit.find((log) => log.action === 'notification.member_paused' && log.entity_id === memberId);
  return { paused_by: entry?.actor_id ?? null, paused_by_name: entry?.actor_name ?? null, paused_at: entry?.created_at ?? nowIso() };
}

export const demoNotificationExtras: Pick<AppApi['notifications'], 'refreshStatuses' | 'pausedMembers'> = {
  async pausedMembers() {
    const database = db();
    requireAdmin(database);
    const today = gymToday();
    return database.preferences
      .filter((pref) => pref.paused_until && pref.paused_until >= today)
      .map((pref): PausedMember | null => {
        const member = database.members.find((candidate) => candidate.id === pref.member_id);
        if (!member) return null;
        return {
          member_id: member.id, member_name: member.full_name, member_code: member.member_code,
          paused_until: pref.paused_until!, pause_reason: pref.pause_reason,
          ...pausedBy(database, member.id),
        };
      })
      .filter((item): item is PausedMember => item !== null)
      .sort((a, b) => a.paused_until.localeCompare(b.paused_until) || a.member_name.localeCompare(b.member_name));
  },

  async refreshStatuses() {
    const database = db();
    requireAdmin(database);
    const before = database.memberships.map((membership) => membership.status).join('|') + database.members.map((member) => member.status).join('|');
    commit(database);
    const after = database.memberships.map((membership) => membership.status).join('|') + database.members.map((member) => member.status).join('|');
    return { memberships_updated: before === after ? 0 : 1, members_updated: before === after ? 0 : 1, business_date: gymToday() };
  },
};

/** Records a failed demo sign-in like auth_login_failure_record (capped). */
export function recordDemoLoginFailure(database: DemoDb, email: string): void {
  const normalized = email.trim().toLowerCase();
  if (!normalized.includes('@')) return;
  const windowStart = Date.now() - 15 * 60 * 1000;
  const recent = database.security_events.filter((event) =>
    event.email === normalized && event.event_type === 'login_failed' && new Date(event.created_at).getTime() > windowStart).length;
  if (recent >= 20) return;
  const profile = database.profiles.find((candidate) => candidate.email.toLowerCase() === normalized);
  // Unknown addresses are not stored in the demo (the server keeps only a hash).
  if (!profile) return;
  database.security_events.unshift({
    id: newId(), event_type: 'login_failed', user_id: profile?.id ?? null, display_name: profile?.display_name ?? null,
    email: normalized, reason: 'invalid_credentials', context: null, created_at: nowIso(),
  });
}
