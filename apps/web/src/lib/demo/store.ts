import { buildDemoSeed, refreshDerived } from './seed';
import type { DemoDb } from './types';

// v2 adds adjustments, disputes, notes, privacy requests, access logs and
// split-shift attendance. Older v1 data is discarded and reseeded.
const STORAGE_KEY = 'rangade.demo.v2';
const SESSION_KEY = 'rangade.demo.session';

let cache: DemoDb | null = null;

export const DEMO_CREDENTIALS = [
  { role: 'admin' as const, email: 'admin@rangadegym.in', password: 'Admin@123', label: 'Admin / Owner' },
  { role: 'admin' as const, email: 'admin2@rangadegym.in', password: 'Admin@123', label: 'Admin (no health access)' },
  { role: 'staff' as const, email: 'staff@rangadegym.in', password: 'Staff@123', label: 'Staff' },
  { role: 'member' as const, email: 'member@rangadegym.in', password: 'Member@123', label: 'Member' },
];

function canUseStorage(): boolean {
  try {
    return typeof window !== 'undefined' && Boolean(window.localStorage);
  } catch {
    return false;
  }
}

export function loadDemoDb(): DemoDb {
  if (cache) {
    refreshDerived(cache);
    return cache;
  }
  if (!canUseStorage()) {
    cache = buildDemoSeed();
    return cache;
  }
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as DemoDb;
      if (parsed.version === 2 && parsed.gym && Array.isArray(parsed.members) && Array.isArray(parsed.adjustments)) {
        if (!Array.isArray(parsed.consent_records)) {
          parsed.consent_records = [];
          for (const preferences of parsed.preferences ?? []) {
            preferences.whatsapp_enabled = false;
            preferences.email_enabled = false;
            preferences.service_updates = false;
            preferences.payment_reminders = false;
            preferences.rejoining_marketing = false;
          }
        }
        parsed.session_email = window.localStorage.getItem(SESSION_KEY) ?? parsed.session_email;
        cache = parsed;
        refreshDerived(cache);
        return cache;
      }
    } catch {
      // Fall through to a clean development seed.
    }
  }
  cache = buildDemoSeed();
  persistDemoDb(cache);
  return cache;
}

export function persistDemoDb(db: DemoDb): void {
  cache = db;
  if (!canUseStorage()) return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  if (db.session_email) window.localStorage.setItem(SESSION_KEY, db.session_email);
  else window.localStorage.removeItem(SESSION_KEY);
}

export function resetDemoDb(): DemoDb {
  cache = buildDemoSeed();
  persistDemoDb(cache);
  return cache;
}

export function demoSessionEmail(): string | null {
  if (!canUseStorage()) return loadDemoDb().session_email;
  return window.localStorage.getItem(SESSION_KEY);
}

export function setDemoSession(email: string | null): void {
  const db = loadDemoDb();
  db.session_email = email;
  persistDemoDb(db);
}

export function demoStorageKey(): string {
  return STORAGE_KEY;
}
