import { Capacitor } from '@capacitor/core';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';

/**
 * Supabase Auth storage adapter (TSD 13.3).
 *
 * - Native (Android/iOS via Capacitor): session + refresh token are kept in platform secure storage
 *   (Android Keystore-backed EncryptedSharedPreferences / iOS Keychain) using @aparajita/capacitor-secure-storage.
 *   Any session previously persisted in WebView localStorage is migrated on first read and then removed.
 * - Web/PWA: falls back to window.localStorage (Supabase default behaviour).
 *
 * Integration (lib/api/supabase.ts):
 *   createClient(url, key, { auth: { ..., storage: supabaseSessionStorage } })
 *
 * Shape matches Supabase's `SupportedStorage` (getItem/setItem/removeItem, sync or async).
 */
export interface SessionStorageAdapter {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

const KEY_PREFIX = 'rangade_';

function safeLocal(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

const webAdapter: SessionStorageAdapter = {
  async getItem(key) {
    return safeLocal()?.getItem(key) ?? null;
  },
  async setItem(key, value) {
    safeLocal()?.setItem(key, value);
  },
  async removeItem(key) {
    safeLocal()?.removeItem(key);
  },
};

let prefixReady: Promise<void> | null = null;
function ensurePrefix(): Promise<void> {
  prefixReady ??= SecureStorage.setKeyPrefix(KEY_PREFIX).catch(() => undefined);
  return prefixReady;
}

const nativeAdapter: SessionStorageAdapter = {
  async getItem(key) {
    await ensurePrefix();
    try {
      const value = await SecureStorage.getItem(key);
      if (value !== null) return value;
    } catch {
      // Corrupted/unavailable keychain entry: fall through to migration check and treat as signed out.
    }
    // One-time migration from older builds that persisted the session in WebView localStorage.
    const legacy = safeLocal()?.getItem(key) ?? null;
    if (legacy !== null) {
      try {
        await SecureStorage.setItem(key, legacy);
        safeLocal()?.removeItem(key);
      } catch {
        // Keep the legacy copy if SecureStorage write failed so the session isn't lost.
      }
    }
    return legacy;
  },
  async setItem(key, value) {
    await ensurePrefix();
    await SecureStorage.setItem(key, value);
  },
  async removeItem(key) {
    await ensurePrefix();
    try {
      await SecureStorage.removeItem(key);
    } finally {
      safeLocal()?.removeItem(key);
    }
  },
};

export const isSecureSessionStorage = Capacitor.isNativePlatform();

/** Storage adapter to pass to Supabase `auth.storage`. */
export const supabaseSessionStorage: SessionStorageAdapter = isSecureSessionStorage ? nativeAdapter : webAdapter;

/** Removes every persisted auth item (used as a belt-and-braces cleanup after sign-out). */
export async function clearPersistedSession(): Promise<void> {
  const local = safeLocal();
  if (local) {
    for (let i = local.length - 1; i >= 0; i--) {
      const key = local.key(i);
      if (key && /^sb-.*-auth-token/.test(key)) local.removeItem(key);
    }
  }
  if (isSecureSessionStorage) {
    await ensurePrefix();
    await SecureStorage.clear().catch(() => undefined);
  }
}
