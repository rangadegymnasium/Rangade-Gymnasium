import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@/lib/api/errors';
import { extensionFor } from '@/lib/image-compress';
import { brandingPathFromUrl, parseStorageRef } from '@/lib/image-ref';
import type { AuthSessionState } from '@/types/domain';
import type { PhotosApi } from '@/types/photos';

type Rpc = <T>(name: string, args?: Record<string, unknown>) => Promise<T>;

/** `photo-<timestamp>.webp` / `logo-<timestamp>.png`: matches the SQL file-name rule [A-Za-z0-9._-]{1,80}\.(webp|jpg|jpeg|png). */
export function imageFileName(prefix: 'photo' | 'logo', type: string, now = Date.now()): string {
  return `${prefix}-${now}.${extensionFor(type)}`;
}

function uploadError(error: unknown): ApiError {
  const message = (error as { message?: string } | null)?.message ?? '';
  if (/exceeded|too large|size/i.test(message)) return new ApiError('VALIDATION', 'The image is too large to upload.', { details: error });
  if (/row-level security|unauthori[sz]ed|permission|403/i.test(message)) {
    return new ApiError('FORBIDDEN', 'You do not have permission to change this image.', { details: error });
  }
  return new ApiError('PROVIDER_ERROR', 'The image could not be uploaded. Check your connection and try again.', { details: error });
}

/** Supabase implementation of api.photos (Storage buckets and RPCs in master section 11.14). */
export function createSupabasePhotosApi(rpc: Rpc, getClient: () => SupabaseClient): PhotosApi {
  async function session(): Promise<AuthSessionState & { user: NonNullable<AuthSessionState['user']> }> {
    const state = await rpc<AuthSessionState>('app_bootstrap');
    if (!state?.user) throw new ApiError('UNAUTHENTICATED', 'Please sign in to continue.');
    return state as AuthSessionState & { user: NonNullable<AuthSessionState['user']> };
  }

  async function upload(bucket: string, path: string, image: Blob): Promise<void> {
    const { error } = await getClient().storage.from(bucket).upload(path, image, {
      contentType: image.type || 'image/webp',
      cacheControl: '31536000',
      upsert: false,
    });
    if (error) throw uploadError(error);
  }

  /** Best effort: a failed delete only leaves an orphan file. */
  async function remove(bucket: string, path: string | null | undefined): Promise<void> {
    if (!path) return;
    try {
      await getClient().storage.from(bucket).remove([path]);
    } catch {
      // ignore
    }
  }

  async function removeRef(ref: string | null | undefined, keep: string | null): Promise<void> {
    if (!ref || ref === keep) return;
    const parsed = parseStorageRef(ref);
    if (parsed) await remove(parsed.bucket, parsed.path);
  }

  /** Upload, then save the reference with the RPC; on RPC failure the new object is removed again. */
  async function uploadThenSave<T>(bucket: string, path: string, image: Blob, save: () => Promise<T>): Promise<T> {
    await upload(bucket, path, image);
    try {
      return await save();
    } catch (error) {
      await remove(bucket, path);
      throw error;
    }
  }

  async function myAvatarRef(userId: string): Promise<string | null> {
    try {
      const { data } = await getClient().from('profiles').select('avatar_url').eq('id', userId).maybeSingle();
      return (data as { avatar_url?: string | null } | null)?.avatar_url ?? null;
    } catch {
      return null;
    }
  }

  return {
    async setGymLogo(image) {
      const { user, gym } = await session();
      const previous = gym?.logo_url ?? null;
      if (!image) {
        const result = await rpc<{ logo_url: string | null }>('admin_set_gym_logo', { p_url: null });
        await remove('branding', brandingPathFromUrl(previous));
        return result;
      }
      const path = `${user.gym_id}/${imageFileName('logo', image.type)}`;
      const url = getClient().storage.from('branding').getPublicUrl(path).data.publicUrl;
      const result = await uploadThenSave('branding', path, image, () => rpc<{ logo_url: string | null }>('admin_set_gym_logo', { p_url: url }));
      const previousPath = brandingPathFromUrl(previous);
      if (previousPath && previousPath !== path) await remove('branding', previousPath);
      return result;
    },

    async setMyPhoto(image) {
      const { user, member } = await session();
      const memberId = user.member_id ?? member?.id ?? null;
      const previous = memberId ? member?.photo_url ?? (await myAvatarRef(user.id)) : await myAvatarRef(user.id);
      if (!image) {
        const result = await rpc<{ avatar_url: string | null }>('profile_set_my_photo', { p_ref: null });
        await removeRef(previous, null);
        return result;
      }
      const bucket = memberId ? 'member-photos' : 'profile-photos';
      const path = `${user.gym_id}/${memberId ?? user.id}/${imageFileName('photo', image.type)}`;
      const ref = `${bucket}/${path}`;
      const result = await uploadThenSave(bucket, path, image, () => rpc<{ avatar_url: string | null }>('profile_set_my_photo', { p_ref: ref }));
      await removeRef(previous, ref);
      return result;
    },

    async setMemberPhoto(memberId, image) {
      const { user } = await session();
      let previous: string | null = null;
      try {
        const { data } = await getClient().from('members').select('photo_url').eq('id', memberId).maybeSingle();
        previous = (data as { photo_url?: string | null } | null)?.photo_url ?? null;
      } catch {
        previous = null;
      }
      if (!image) {
        const result = await rpc<{ photo_url: string | null }>('admin_set_member_photo', { p_member_id: memberId, p_ref: null });
        await removeRef(previous, null);
        return result;
      }
      const path = `${user.gym_id}/${memberId}/${imageFileName('photo', image.type)}`;
      const ref = `member-photos/${path}`;
      const result = await uploadThenSave('member-photos', path, image, () =>
        rpc<{ photo_url: string | null }>('admin_set_member_photo', { p_member_id: memberId, p_ref: ref }));
      await removeRef(previous, ref);
      return result;
    },

    async signedUrl(ref, expiresInSeconds) {
      const parsed = parseStorageRef(ref);
      if (!parsed) throw new ApiError('VALIDATION', 'Not a stored photo reference.');
      const { data, error } = await getClient().storage.from(parsed.bucket).createSignedUrl(parsed.path, expiresInSeconds);
      if (error || !data?.signedUrl) throw new ApiError('NOT_FOUND', 'The photo could not be loaded.', { details: error });
      return data.signedUrl;
    },
  };
}
