import { ApiError } from '@/lib/api/errors';
import type { AppApi } from '@/lib/api/types';
import { gymToday } from '@/lib/dates';
import { normaliseIndianPhone } from '@/lib/phone';
import type {
  HealthDeclaration,
  Member,
  MemberDetail,
  MemberDuplicate,
  MemberFilters,
  MemberListItem,
} from '@/types/domain';
import {
  addAudit,
  commit,
  currentMembershipFor,
  currentProfile,
  db,
  mapMemberListItem,
  newId,
  nowIso,
  outstandingForMember,
  paginate,
  requireAdmin,
  requireStaffOrAdmin,
  hasHealthAccess,
  logHealthAccess,
} from './helpers';
import { recordCommunicationConsent } from './notifications';
import { demoCreateMemberLogin } from './api-extras';

function duplicateCandidates(phone: string, excludeId?: string): MemberDuplicate[] {
  const database = db();
  const normalised = normaliseIndianPhone(phone);
  return database.members
    .filter((member) => member.id !== excludeId && !member.merged_into_member_id && member.status !== 'cancelled')
    .filter((member) => {
      const memberPhone = normaliseIndianPhone(member.phone);
      return normalised.valid && memberPhone.e164 === normalised.e164;
    })
    .slice(0, 5)
    .map((member) => ({
      id: member.id,
      member_code: member.member_code,
      full_name: member.full_name,
      phone: member.phone,
      status: member.status,
      joined_on: member.joined_on,
      match_reason: 'Same mobile number',
    }));
}

function filterMembers(database: ReturnType<typeof db>, filters: MemberFilters): MemberListItem[] {
  const query = filters.search?.trim().toLowerCase() ?? '';
  const digits = query.replace(/\D/g, '');
  let rows = database.members.filter((member) => !member.merged_into_member_id);

  if (filters.status && filters.status !== 'all') {
    rows = rows.filter((member) => member.status === filters.status);
  }
  if (query) {
    rows = rows.filter((member) => {
      const phoneDigits = member.phone.replace(/\D/g, '');
      return (
        member.full_name.toLowerCase().includes(query) ||
        member.member_code.toLowerCase().includes(query) ||
        (member.email?.toLowerCase().includes(query) ?? false) ||
        (digits.length >= 3 && phoneDigits.includes(digits))
      );
    });
  }
  if (filters.plan_id) {
    rows = rows.filter((member) => currentMembershipFor(database, member.id)?.plan_id === filters.plan_id);
  }
  if (filters.membership_state && filters.membership_state !== 'none') {
    rows = rows.filter((member) => {
      const membership = currentMembershipFor(database, member.id);
      if (!membership) return false;
      if (filters.membership_state === 'active') return ['active', 'frozen', 'upcoming'].includes(membership.effective_status);
      if (filters.membership_state === 'expiring') return membership.effective_status === 'expiring_soon';
      if (filters.membership_state === 'expired') return membership.effective_status === 'expired';
      return true;
    });
  } else if (filters.membership_state === 'none') {
    rows = rows.filter((member) => !currentMembershipFor(database, member.id));
  }
  if (filters.joined_from) rows = rows.filter((member) => member.joined_on >= filters.joined_from!);
  if (filters.joined_to) rows = rows.filter((member) => member.joined_on <= filters.joined_to!);
  if (filters.expiry_from || filters.expiry_to) {
    rows = rows.filter((member) => {
      const membership = currentMembershipFor(database, member.id);
      if (!membership) return false;
      if (filters.expiry_from && membership.end_date < filters.expiry_from) return false;
      if (filters.expiry_to && membership.end_date > filters.expiry_to) return false;
      return true;
    });
  }

  let items = rows.map((member) => mapMemberListItem(database, member));
  if (filters.has_outstanding !== undefined) {
    items = items.filter((item) => (item.outstanding_minor > 0) === filters.has_outstanding);
  }
  switch (filters.sort) {
    case 'name':
      items.sort((a, b) => a.full_name.localeCompare(b.full_name));
      break;
    case 'expiry':
      items.sort((a, b) => (a.membership_end_date ?? '9999').localeCompare(b.membership_end_date ?? '9999'));
      break;
    case 'outstanding':
      items.sort((a, b) => b.outstanding_minor - a.outstanding_minor);
      break;
    default:
      items.sort((a, b) => b.joined_on.localeCompare(a.joined_on) || b.member_code.localeCompare(a.member_code));
  }
  return items;
}

export const demoMembersApi: Omit<AppApi['members'], 'notes' | 'addNote' | 'archiveNote' | 'staffSummary' | 'createLogin' | 'setLoginPassword'> = {
  async list(filters) {
    const database = db();
    requireStaffOrAdmin(database);
    const rows = filterMembers(database, filters);
    return paginate(rows, filters.page ?? 1, filters.page_size ?? 20);
  },

  async get(id) {
    const database = db();
    const profile = currentProfile(database);
    const member = database.members.find((candidate) => candidate.id === id);
    if (!member) throw new ApiError('NOT_FOUND', 'Member record not found.');
    if (profile.role === 'member' && profile.member_id !== member.id) {
      throw new ApiError('FORBIDDEN', 'You can only view your own member record.');
    }

    const memberships = database.memberships
      .filter((membership) => membership.member_id === member.id)
      .sort((a, b) => b.start_date.localeCompare(a.start_date));
    const current = currentMembershipFor(database, member.id);
    const payments = database.payments
      .filter((payment) => payment.member_id === member.id)
      .sort((a, b) => b.received_at.localeCompare(a.received_at));
    const invoices = database.invoices
      .filter((invoice) => invoice.member_id === member.id)
      .sort((a, b) => b.invoice_date.localeCompare(a.invoice_date));
    const tasks = database.tasks.filter((task) => task.member_id === member.id);
    const preferences = database.preferences.find((pref) => pref.member_id === member.id) ?? null;
    const isStaff = profile.role === 'staff';
    const ownRecord = profile.member_id === member.id;
    const canViewHealth = ownRecord || (profile.role !== 'member' && hasHealthAccess(profile));
    const health = canViewHealth
      ? database.health
          .filter((declaration) => declaration.member_id === member.id && declaration.is_current)
          .sort((a, b) => b.version - a.version)[0] ?? null
      : null;

    if (health && !ownRecord) {
      logHealthAccess(database, profile, member.id, 'profile_view');
      commit(database);
    }
    return {
      ...member,
      health_restricted: profile.role !== 'member' && !canViewHealth,
      memberships,
      payments: isStaff ? [] : payments,
      invoices: isStaff ? [] : invoices,
      current_membership: current,
      outstanding_minor: isStaff ? 0 : outstandingForMember(database, member.id),
      total_paid_minor: isStaff
        ? 0
        : payments.filter((payment) => payment.status === 'paid').reduce((total, payment) => total + payment.amount_minor, 0),
      health_declaration: health,
      notification_preferences: preferences,
      tasks,
    } satisfies MemberDetail;
  },

  async create(input) {
    const database = db();
    const profile = requireStaffOrAdmin(database);
    if (profile.role === 'staff' && input.create_login) {
      throw new ApiError('FORBIDDEN', 'Only an admin can create a member login.');
    }
    const phone = normaliseIndianPhone(input.phone);
    if (!phone.valid) throw new ApiError('VALIDATION', 'Enter a valid Indian mobile number.');
    if (!input.full_name.trim()) throw new ApiError('VALIDATION', 'Enter the member’s full name.');
    if (input.email?.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(input.email.trim())) {
      throw new ApiError('VALIDATION', 'Enter a valid email address.');
    }
    if (!normaliseIndianPhone(input.emergency_contact_phone).valid) {
      throw new ApiError('VALIDATION', 'Enter a valid emergency contact number.');
    }
    const duplicates = duplicateCandidates(phone.e164);
    const overrideReason = input.duplicate_override_reason?.trim() || null;
    if (overrideReason !== null && overrideReason.length < 5) {
      throw new ApiError('VALIDATION', 'Give a reason of at least 5 characters for keeping a duplicate.');
    }
    if (duplicates.length > 0 && !input.allow_duplicate) {
      throw new ApiError('DUPLICATE_MEMBER', 'A member with this mobile number already exists. Review the duplicate before continuing.', {
        details: duplicates,
      });
    }

    const year = Number(gymToday().slice(0, 4));
    if (database.counters.member_year !== year) {
      database.counters.member_year = year;
      database.counters.member_sequence = 0;
    }
    database.counters.member_sequence += 1;
    const memberCode = `${database.gym.settings.member_id_prefix}-${year}-${String(database.counters.member_sequence).padStart(4, '0')}`;
    const memberId = newId();
    const timestamp = nowIso();
    const member: Member = {
      id: memberId,
      gym_id: database.gym.id,
      member_code: memberCode,
      auth_user_id: null,
      full_name: input.full_name.trim(),
      phone: phone.e164,
      email: input.email?.trim() || null,
      date_of_birth: input.date_of_birth || null,
      address: input.address?.trim() || null,
      emergency_contact_name: input.emergency_contact_name.trim(),
      emergency_contact_phone: normaliseIndianPhone(input.emergency_contact_phone).e164,
      joined_on: input.joined_on,
      photo_url: null,
      preferred_channel: input.preferred_channel,
      status: 'enquiry',
      notes: input.notes?.trim() || null,
      deactivated_at: null,
      merged_into_member_id: null,
      created_at: timestamp,
      updated_at: timestamp,
    };

    if (input.create_login) {
      // No password: it defaults to the member's mobile number (owner decision 2026-12-05).
      const login = demoCreateMemberLogin(database, input.phone, input.login_password || undefined, memberId);
      const loginId = login.userId;
      member.auth_user_id = loginId;
      database.profiles.push({
        id: loginId,
        gym_id: database.gym.id,
        email: login.email,
        password: login.password,
        display_name: member.full_name,
        phone: phone.e164,
        role: 'member',
        account_status: 'active',
        member_id: memberId,
        staff_id: null,
      });
    }

    database.members.push(member);
    database.preferences.push({
      member_id: memberId,
      whatsapp_enabled: input.whatsapp_enabled ?? false,
      email_enabled: Boolean(member.email) && (input.email_enabled ?? false),
      service_updates: input.service_updates ?? false,
      payment_reminders: input.payment_reminders ?? false,
      rejoining_marketing: input.rejoining_marketing ?? false,
      paused_until: null,
      pause_reason: null,
    });
    const communicationPreferences = database.preferences[database.preferences.length - 1]!;
    const privacyNotice = input.privacy_notice_version?.trim()
      || ((database.gym.settings as unknown as Record<string, unknown>).privacy_notice_version as string | undefined) || null;
    member.privacy_notice_version = privacyNotice;
    member.consent_wording_version = input.consent_wording_version?.trim() || 'registration-consent-v1';
    member.duplicate_override_reason = duplicates.length > 0 ? overrideReason : null;
    recordCommunicationConsent(database, memberId, communicationPreferences, 'member_registration', {
      wording: member.consent_wording_version, privacyNotice,
    });
    if (duplicates.length > 0) {
      addAudit(database, 'member.duplicate_override', 'member', memberId, {
        reason: overrideReason ?? undefined, context: { duplicates }, profile,
      });
    }
    addAudit(database, 'member.created', 'member', memberId, {
      context: {
        member_code: memberCode,
        duplicate_override: duplicates.length > 0,
        login_created: Boolean(member.auth_user_id),
      },
      profile,
    });
    commit(database);
    return { member, duplicates };
  },

  async update(id, input) {
    const database = db();
    const profile = requireStaffOrAdmin(database);
    const member = database.members.find((candidate) => candidate.id === id);
    if (!member) throw new ApiError('NOT_FOUND', 'Member record not found.');
    if (profile.role === 'staff') {
      const allowed = Object.keys(input).every((key) => key === 'notes');
      if (!allowed) throw new ApiError('FORBIDDEN', 'Staff can only add operational notes to a member record.');
    }
    if (input.phone && normaliseIndianPhone(input.phone).e164 !== member.phone) {
      const duplicates = duplicateCandidates(input.phone, id);
      if (duplicates.length > 0) {
        throw new ApiError('DUPLICATE_MEMBER', 'Another member already uses this mobile number.', { details: duplicates });
      }
    }
    const before = { ...member };
    if (input.full_name !== undefined) member.full_name = input.full_name.trim();
    if (input.phone !== undefined) member.phone = normaliseIndianPhone(input.phone).e164;
    if (input.email !== undefined) member.email = input.email?.trim() || null;
    if (input.date_of_birth !== undefined) member.date_of_birth = input.date_of_birth || null;
    if (input.address !== undefined) member.address = input.address?.trim() || null;
    if (input.emergency_contact_name !== undefined) member.emergency_contact_name = input.emergency_contact_name.trim();
    if (input.emergency_contact_phone !== undefined) {
      member.emergency_contact_phone = normaliseIndianPhone(input.emergency_contact_phone).e164;
    }
    if (input.joined_on !== undefined && input.joined_on !== member.joined_on) {
      // Mirrors member_update (11.6): owner only, a real date, not in the future. The member code is kept.
      if (profile.role !== 'admin') throw new ApiError('FORBIDDEN', 'Only the gym owner can change the joining date.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.joined_on)) throw new ApiError('VALIDATION', 'Enter a valid joining date.');
      if (input.joined_on > gymToday()) throw new ApiError('VALIDATION', 'The joining date cannot be in the future.');
      member.joined_on = input.joined_on;
    }
    if (input.preferred_channel !== undefined) member.preferred_channel = input.preferred_channel;
    if (input.notes !== undefined) member.notes = input.notes?.trim() || null;
    if (input.status !== undefined) {
      if (profile.role !== 'admin') throw new ApiError('FORBIDDEN', 'Only an admin can change a member’s status.');
      member.status = input.status;
      if (input.status === 'cancelled') member.deactivated_at = nowIso();
    }
    member.updated_at = nowIso();
    addAudit(database, 'member.updated', 'member', id, {
      context: { before, after: member, changed_fields: Object.keys(input) },
      profile,
    });
    commit(database);
    return member;
  },

  async deactivate(id, reason) {
    const database = db();
    const profile = requireAdmin(database);
    if (!reason.trim()) throw new ApiError('VALIDATION', 'A reason is required to deactivate a member.');
    const member = database.members.find((candidate) => candidate.id === id);
    if (!member) throw new ApiError('NOT_FOUND', 'Member record not found.');
    member.status = 'cancelled';
    member.deactivated_at = nowIso();
    member.updated_at = nowIso();
    const login = database.profiles.find((candidate) => candidate.member_id === member.id);
    if (login) login.account_status = 'suspended';
    addAudit(database, 'member.deactivated', 'member', id, { reason, context: { member_code: member.member_code }, profile });
    commit(database);
  },

  async duplicates(phone, excludeId) {
    const database = db();
    requireStaffOrAdmin(database);
    if (!normaliseIndianPhone(phone).valid) return [];
    return duplicateCandidates(phone, excludeId);
  },

  async merge(sourceId, targetId, reason) {
    const database = db();
    const profile = requireAdmin(database);
    if (!reason.trim()) throw new ApiError('VALIDATION', 'A reason is required to merge member records.');
    if (sourceId === targetId) throw new ApiError('VALIDATION', 'Choose two different member records.');
    const source = database.members.find((candidate) => candidate.id === sourceId);
    const target = database.members.find((candidate) => candidate.id === targetId);
    if (!source || !target) throw new ApiError('NOT_FOUND', 'One of the member records could not be found.');
    if (source.merged_into_member_id) throw new ApiError('CONFLICT', 'This member record has already been merged.');
    if (target.merged_into_member_id || target.status === 'cancelled') {
      throw new ApiError('CONFLICT', 'Choose an active target member record.');
    }

    const counts = {
      memberships: 0,
      payments: 0,
      invoices: 0,
      receipts: 0,
      health: 0,
      tasks: 0,
      notifications: 0,
    };
    for (const membership of database.memberships) {
      if (membership.member_id === sourceId) {
        membership.member_id = targetId;
        counts.memberships += 1;
      }
    }
    for (const payment of database.payments) {
      if (payment.member_id === sourceId) {
        payment.member_id = targetId;
        counts.payments += 1;
      }
    }
    for (const invoice of database.invoices) {
      if (invoice.member_id === sourceId) {
        invoice.member_id = targetId;
        counts.invoices += 1;
      }
    }
    for (const receipt of database.receipts) {
      if (receipt.member_id === sourceId) {
        receipt.member_id = targetId;
        counts.receipts += 1;
      }
    }
    const sourceHealth = database.health.filter((declaration) => declaration.member_id === sourceId);
    const targetHasCurrent = database.health.some((declaration) => declaration.member_id === targetId && declaration.is_current);
    for (const declaration of sourceHealth) {
      declaration.member_id = targetId;
      declaration.is_current = false;
      counts.health += 1;
    }
    if (!targetHasCurrent && sourceHealth.length > 0) {
      const latest = [...sourceHealth].sort((a, b) => b.version - a.version)[0];
      if (latest) latest.is_current = true;
    }
    for (const task of database.tasks) {
      if (task.member_id === sourceId) {
        task.member_id = targetId;
        counts.tasks += 1;
      }
    }
    for (const notification of database.outbox) {
      if (notification.member_id === sourceId) {
        notification.member_id = targetId;
        counts.notifications += 1;
      }
    }
    const sourcePrefs = database.preferences.find((pref) => pref.member_id === sourceId);
    const targetPrefs = database.preferences.find((pref) => pref.member_id === targetId);
    if (sourcePrefs) {
      if (targetPrefs) {
        targetPrefs.whatsapp_enabled ||= sourcePrefs.whatsapp_enabled;
        targetPrefs.email_enabled ||= sourcePrefs.email_enabled;
        targetPrefs.payment_reminders ||= sourcePrefs.payment_reminders;
        targetPrefs.service_updates ||= sourcePrefs.service_updates;
        targetPrefs.rejoining_marketing ||= sourcePrefs.rejoining_marketing;
        database.preferences = database.preferences.filter((pref) => pref.member_id !== sourceId);
      } else {
        sourcePrefs.member_id = targetId;
      }
    }
    const sourceLogin = database.profiles.find((candidate) => candidate.member_id === sourceId);
    if (sourceLogin) {
      if (target.auth_user_id) {
        sourceLogin.account_status = 'suspended';
        sourceLogin.member_id = null;
      } else {
        target.auth_user_id = sourceLogin.id;
        sourceLogin.member_id = targetId;
        sourceLogin.display_name = target.full_name;
      }
    }
    source.merged_into_member_id = targetId;
    source.status = 'cancelled';
    source.deactivated_at = nowIso();
    source.updated_at = nowIso();
    target.updated_at = nowIso();
    addAudit(database, 'member.merged', 'member', targetId, {
      reason,
      context: { source_member_id: sourceId, target_member_id: targetId, moved: counts },
      profile,
    });
    commit(database);
  },
};

function canAccessHealth(memberId: string): { database: ReturnType<typeof db>; profile: ReturnType<typeof currentProfile> } {
  const database = db();
  const profile = currentProfile(database);
  if (profile.role === 'member' && profile.member_id === memberId) return { database, profile };
  if (profile.role !== 'member' && hasHealthAccess(profile)) return { database, profile };
  throw new ApiError('FORBIDDEN', 'You do not have permission to view this health information.');
}

export const demoHealthApi: Omit<AppApi['health'], 'accessLog' | 'flagForReview' | 'markReviewed'> = {
  async list(memberId) {
    const { database, profile } = canAccessHealth(memberId);
    if (profile.role !== 'member') {
      logHealthAccess(database, profile, memberId, 'history_view');
      commit(database);
      const recent = database.audit.find(
        (log) =>
          log.action === 'health_declaration.viewed' &&
          log.entity_id === memberId &&
          log.actor_id === profile.id &&
          Date.now() - new Date(log.created_at).getTime() < 10 * 60 * 1000,
      );
      if (!recent) {
        addAudit(database, 'health_declaration.viewed', 'member', memberId, {
          reason: 'Authorised health declaration access',
          context: { member_id: memberId },
          profile,
        });
        commit(database);
      }
    }
    const rows = database.health
      .filter((declaration) => declaration.member_id === memberId)
      .sort((a, b) => b.version - a.version);
    if (profile.role === 'member') {
      // Owner-review flags are visible only to health-permitted staff/admins.
      return rows.map(({ requires_owner_review: _r, flag_reason: _f, flagged_at: _fa, reviewed_by: _rb,
        reviewed_by_name: _rn, reviewed_at: _ra, review_note: _n, ...rest }) => rest);
    }
    return rows.map((row) => ({ ...row, requires_owner_review: row.requires_owner_review ?? false }));
  },

  async submit(memberId, input) {
    const { database, profile } = canAccessHealth(memberId);
    if (!input.privacy_acknowledged) {
      throw new ApiError('VALIDATION', 'The privacy notice must be acknowledged before saving.');
    }
    if (profile.role === 'member' && profile.member_id !== memberId) {
      throw new ApiError('FORBIDDEN', 'You can only submit your own declaration.');
    }
    const versions = database.health.filter((declaration) => declaration.member_id === memberId);
    const nextVersion = versions.reduce((max, declaration) => Math.max(max, declaration.version), 0) + 1;
    for (const declaration of versions) declaration.is_current = false;
    const declaration: HealthDeclaration = {
      id: newId(),
      member_id: memberId,
      version: nextVersion,
      injuries: input.injuries?.trim() || null,
      physical_limitations: input.physical_limitations?.trim() || null,
      allergies: input.allergies?.trim() || null,
      ongoing_conditions: input.ongoing_conditions?.trim() || null,
      medical_clearance_note: input.medical_clearance_note?.trim() || null,
      emergency_contact_name: input.emergency_contact_name.trim(),
      emergency_contact_phone: normaliseIndianPhone(input.emergency_contact_phone).e164,
      privacy_acknowledged: true,
      acknowledgement_version: 'health-notice-v1',
      submitted_at: nowIso(),
      submitted_by: profile.id,
      is_current: true,
    };
    if (declaration.injuries || declaration.physical_limitations || declaration.ongoing_conditions) {
      declaration.requires_owner_review = true;
      declaration.flag_reason = 'Declaration mentions an injury, limitation or ongoing condition.';
      declaration.flagged_at = declaration.submitted_at;
    }
    database.health.push(declaration);
    addAudit(database, 'health_declaration.submitted', 'health_declaration', declaration.id, {
      context: { member_id: memberId, version: nextVersion, submitted_by_role: profile.role },
      profile,
    });
    commit(database);
    return declaration;
  },
};
