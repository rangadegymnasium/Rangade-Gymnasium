import { ApiError } from '@/lib/api/errors';
import { HARD_LIMIT_BYTES } from '@/lib/image-compress';
import type { PhotosApi } from '@/types/photos';
import { addAudit, commit, currentProfile, db, nowIso, requireAdmin } from './helpers';

/**
 * Demo twin of master section 11.14. There is no Storage here: the compressed image is kept as a data: URL on the
 * row itself (gyms.logo_url, profiles.avatar_url, members.photo_url) and shown directly.
 */
const ALLOWED_TYPES = ['image/webp', 'image/jpeg', 'image/png'];

async function toDataUrl(image: Blob): Promise<string> {
  if (!ALLOWED_TYPES.includes(image.type)) throw new ApiError('VALIDATION', 'Only WebP, JPEG or PNG images can be saved.');
  if (image.size > HARD_LIMIT_BYTES) throw new ApiError('VALIDATION', 'The image is too large to upload.');
  const bytes = new Uint8Array(await image.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return `data:${image.type};base64,${btoa(binary)}`;
}

export const demoPhotosApi: PhotosApi = {
  async setGymLogo(image) {
    const url = image ? await toDataUrl(image) : null;
    const database = db();
    requireAdmin(database);
    database.gym.logo_url = url;
    addAudit(database, url ? 'settings.logo_updated' : 'settings.logo_removed', 'gym', database.gym.id);
    commit(database);
    return { logo_url: url };
  },

  async setMyPhoto(image) {
    const url = image ? await toDataUrl(image) : null;
    const database = db();
    const profile = currentProfile(database);
    profile.avatar_url = url;
    const member = profile.member_id ? database.members.find((candidate) => candidate.id === profile.member_id) : undefined;
    if (member) {
      member.photo_url = url;
      member.updated_at = nowIso();
    }
    addAudit(database, url ? 'profile.photo_updated' : 'profile.photo_removed', 'profile', profile.id, { context: { member_id: member?.id ?? null } });
    commit(database);
    return { avatar_url: url };
  },

  async setMemberPhoto(memberId, image) {
    const url = image ? await toDataUrl(image) : null;
    const database = db();
    requireAdmin(database);
    const member = database.members.find((candidate) => candidate.id === memberId);
    if (!member) throw new ApiError('NOT_FOUND', 'Member not found.');
    member.photo_url = url;
    member.updated_at = nowIso();
    const login = database.profiles.find((candidate) => candidate.member_id === member.id || candidate.id === member.auth_user_id);
    if (login) login.avatar_url = url;
    addAudit(database, url ? 'member.photo_updated' : 'member.photo_removed', 'member', member.id);
    commit(database);
    return { photo_url: url };
  },

  // The demo never stores bucket references; return the reference so callers can show it if it is a URL.
  async signedUrl(ref) {
    return ref;
  },
};
