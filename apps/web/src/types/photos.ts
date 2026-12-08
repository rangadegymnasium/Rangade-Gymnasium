/**
 * Logo and profile photos (master SQL section 11.14). Images are compressed in the browser (lib/image-compress.ts)
 * and stored in Supabase Storage; table rows keep only a short reference:
 *   gyms.logo_url        public URL of an object in the 'branding' bucket
 *   profiles.avatar_url  'profile-photos/<gym>/<user>/<file>' (staff/admin) or 'member-photos/<gym>/<member>/<file>'
 *   members.photo_url    'member-photos/<gym>/<member>/<file>'
 * Older rows may hold a full http(s) URL (imports) and the demo stores data: URLs; both are shown as they are.
 */
export interface PhotosApi {
  /** Admin: uploads the compressed logo and makes it the gym logo; null removes it. */
  setGymLogo(image: Blob | null): Promise<{ logo_url: string | null }>;
  /** Signed-in user: sets (or with null clears) their own photo. Members also update members.photo_url. */
  setMyPhoto(image: Blob | null): Promise<{ avatar_url: string | null }>;
  /** Admin: sets (or with null clears) a member's photo. */
  setMemberPhoto(memberId: string, image: Blob | null): Promise<{ photo_url: string | null }>;
  /** Short-lived URL for a 'bucket/path' reference in a private bucket. */
  signedUrl(ref: string, expiresInSeconds: number): Promise<string>;
}
