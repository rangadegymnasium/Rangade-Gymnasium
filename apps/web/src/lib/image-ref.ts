import { useEffect, useReducer } from 'react';

/**
 * Stored image references (master SQL 11.14) and how to show them:
 *   - http(s):, data:, blob: URLs and site paths ("/logo.webp") are shown directly;
 *   - 'member-photos/<gym>/<id>/<file>' and 'profile-photos/…' live in private buckets and need a short-lived
 *     signed URL (cached in memory per reference, refreshed before it expires);
 *   - anything else is ignored (initials are shown instead).
 */

export const PRIVATE_PHOTO_BUCKETS = ['member-photos', 'profile-photos'] as const;
export type PrivatePhotoBucket = (typeof PRIVATE_PHOTO_BUCKETS)[number];

export const SIGNED_URL_TTL_SECONDS = 60 * 60;
/** Fetch a new signed URL this long before the old one expires. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export function isDirectImageUrl(ref: string): boolean {
  return /^(https?:|data:image\/|blob:)/i.test(ref) || (ref.startsWith('/') && !ref.startsWith('//'));
}

/** Splits 'bucket/path' for a private photo bucket; null for anything else. */
export function parseStorageRef(ref: string | null | undefined): { bucket: PrivatePhotoBucket; path: string } | null {
  if (!ref) return null;
  const slash = ref.indexOf('/');
  if (slash <= 0) return null;
  const bucket = ref.slice(0, slash);
  const path = ref.slice(slash + 1);
  if (!(PRIVATE_PHOTO_BUCKETS as readonly string[]).includes(bucket) || !path || path.includes('..')) return null;
  return { bucket: bucket as PrivatePhotoBucket, path };
}

/** Object path inside the public 'branding' bucket for a logo URL (to delete an old logo); null if not one. */
export function brandingPathFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const marker = '/storage/v1/object/public/branding/';
  const index = url.indexOf(marker);
  if (index < 0) return null;
  const path = url.slice(index + marker.length).split('?')[0] ?? '';
  return path && !path.includes('..') ? decodeURIComponent(path) : null;
}

/* Signed URL cache ------------------------------------------------------ */

type Signer = (ref: string, expiresInSeconds: number) => Promise<string>;

interface Entry {
  url: string | null;
  expiresAt: number;
  pending: Promise<void> | null;
}

const cache = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();
let signerOverride: Signer | null = null;

async function defaultSigner(ref: string, expiresInSeconds: number): Promise<string> {
  // Imported lazily so the Avatar component does not pull the API client into every bundle/test that renders it.
  const { api } = await import('@/lib/api/client');
  return api.photos.signedUrl(ref, expiresInSeconds);
}

/** Clears cached private signed URLs (e.g. on sign-out or user switch). */
export function clearSignedUrlCache(): void {
  cache.clear();
}

/** Tests: replace the signer (null restores the API) and empty the cache. */
export function setImageRefSignerForTests(signer: Signer | null): void {
  signerOverride = signer;
  cache.clear();
}

function notify(ref: string): void {
  listeners.get(ref)?.forEach((listener) => listener());
}

function fresh(entry: Entry | undefined, now = Date.now()): boolean {
  return Boolean(entry && entry.expiresAt - REFRESH_MARGIN_MS > now);
}

/** Starts (or reuses) a signed-URL request for the reference. */
export function ensureSignedUrl(ref: string): Promise<void> {
  const existing = cache.get(ref);
  if (existing?.pending) return existing.pending;
  if (fresh(existing)) return Promise.resolve();
  const entry: Entry = existing ?? { url: null, expiresAt: 0, pending: null };
  const signer = signerOverride ?? defaultSigner;
  entry.pending = signer(ref, SIGNED_URL_TTL_SECONDS)
    .then((url) => {
      entry.url = url;
      entry.expiresAt = Date.now() + SIGNED_URL_TTL_SECONDS * 1000;
    })
    .catch(() => {
      // Missing object or no access: show initials; try again in a minute.
      entry.url = null;
      entry.expiresAt = Date.now() + REFRESH_MARGIN_MS + 60_000;
    })
    .finally(() => {
      entry.pending = null;
      notify(ref);
    });
  cache.set(ref, entry);
  return entry.pending;
}

/** The cached signed URL (may be slightly stale while a refresh runs), or null. */
export function cachedSignedUrl(ref: string): string | null {
  const entry = cache.get(ref);
  return entry && entry.expiresAt > Date.now() ? entry.url : null;
}

/**
 * A displayable URL for a stored image reference: direct URLs as they are, private-bucket references as a signed URL
 * (null until it arrives, then refreshed before it expires). Null for empty/unknown references.
 */
export function useImageRef(ref: string | null | undefined): string | null {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const value = ref?.trim() || null;
  const direct = value !== null && isDirectImageUrl(value);
  const signed = value !== null && !direct && parseStorageRef(value) !== null;

  useEffect(() => {
    if (!signed || !value) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      const entry = cache.get(value);
      const wait = entry ? Math.max(5_000, entry.expiresAt - REFRESH_MARGIN_MS - Date.now()) : 60_000;
      timer = setTimeout(() => { void ensureSignedUrl(value); }, wait);
    };
    const listener = () => {
      rerender();
      schedule();
    };
    let set = listeners.get(value);
    if (!set) listeners.set(value, (set = new Set()));
    set.add(listener);
    void ensureSignedUrl(value);
    if (fresh(cache.get(value))) schedule();
    return () => {
      if (timer) clearTimeout(timer);
      set.delete(listener);
    };
  }, [signed, value]);

  if (!value) return null;
  if (direct) return value;
  return signed ? cachedSignedUrl(value) : null;
}
