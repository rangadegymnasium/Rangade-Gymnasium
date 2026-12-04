import { ApiError } from '@/lib/api/errors';
import type { AppApi } from '@/lib/api/types';
import type { AuthSessionState } from '@/types/domain';
import { commit, currentProfile, db, newId, normalizeEmail, nowIso, toAuthUser } from './helpers';
import { setDemoSession } from './store';
import { recordDemoLoginFailure } from './api-extras';
import { authEmailFromIdentifier, passwordProblem } from '@/lib/login-id';

export const demoAuthApi: AppApi['auth'] = {
  async signIn(identifier, password) {
    const email = authEmailFromIdentifier(identifier);
    if (!email) throw new ApiError('VALIDATION', 'Enter your 10-digit mobile number or email address.');
    const database = db();
    const profile = database.profiles.find((candidate) => normalizeEmail(candidate.email) === normalizeEmail(email));
    if (!profile || profile.password !== password) {
      recordDemoLoginFailure(database, email);
      commit(database);
      throw new ApiError('UNAUTHENTICATED', 'Mobile number / email or password is incorrect.');
    }
    if (profile.account_status !== 'active') {
      throw new ApiError('FORBIDDEN', 'This account is suspended or deactivated. Contact the gym owner.');
    }
    database.session_email = profile.email;
    commit(database);
    setDemoSession(profile.email);
    return toAuthUser(profile);
  },

  async signOut() {
    const database = db();
    database.session_email = null;
    commit(database);
    setDemoSession(null);
  },

  async getCurrentUser() {
    try {
      const database = db();
      if (!database.session_email) return null;
      return toAuthUser(currentProfile(database));
    } catch {
      return null;
    }
  },

  async requestPasswordReset(email) {
    if (!email.includes('@')) {
      throw new ApiError('VALIDATION', 'Mobile-number logins are reset by the gym. Ask the front desk for a new password.');
    }
    // Never reveal whether an account exists.
    const database = db();
    const profile = database.profiles.find((candidate) => normalizeEmail(candidate.email) === normalizeEmail(email));
    if (profile) commit(database);
    await new Promise((resolve) => setTimeout(resolve, 350));
  },

  async changePassword(currentPassword, newPassword) {
    const problem = passwordProblem(newPassword);
    if (problem) throw new ApiError('VALIDATION', problem);
    const database = db();
    const profile = currentProfile(database);
    if (profile.role === 'staff') throw new ApiError('FORBIDDEN', 'Staff passwords are set by the gym admin.');
    if (profile.password !== currentPassword) throw new ApiError('VALIDATION', 'Your current password is incorrect.');
    profile.password = newPassword;
    database.audit.unshift({
      id: newId(), actor_id: profile.id, actor_name: profile.display_name, actor_role: profile.role,
      action: 'auth.password_changed', entity_type: 'profile', entity_id: profile.id, reason: null, context: null, created_at: nowIso(),
    });
    commit(database);
  },

  async updatePassword(password) {
    if (password.length < 8) throw new ApiError('VALIDATION', 'Password must be at least 8 characters.');
    const database = db();
    const profile = currentProfile(database);
    profile.password = password;
    database.audit.unshift({
      id: newId(),
      actor_id: profile.id,
      actor_name: profile.display_name,
      actor_role: profile.role,
      action: 'auth.password_changed',
      entity_type: 'profile',
      entity_id: profile.id,
      reason: null,
      context: null,
      created_at: nowIso(),
    });
    commit(database);
  },

  async refreshSession() {},

  onAuthStateChange() {
    return () => undefined;
  },
};

export async function demoBootstrap(): Promise<AuthSessionState> {
  const database = db();
  const profile = currentProfile(database);
  const gym = database.gym;
  const member = database.members.find((candidate) => candidate.id === profile.member_id) ?? null;
  const staff = database.staff.find((candidate) => candidate.id === profile.staff_id) ?? null;
  return { user: toAuthUser(profile), gym, member, staff };
}
