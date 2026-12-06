/**
 * App languages: English (default), हिन्दी (hi), मराठी (mr). In-house, dependency-free: typed dictionaries plus a
 * tiny store. English ships in the main bundle; Hindi and Marathi are separate chunks loaded when chosen.
 *
 * ─── Using it ────────────────────────────────────────────────────────────────────────────────────────────────
 *   import { useT } from '@/lib/i18n';
 *   const t = useT();
 *   t('common.save')                               // "Save" / "सेव करें" / "सेव्ह करा"
 *   t('shell.notificationsUnread', { count: 3 })   // placeholders are type-checked: {count} is required here
 *   t('common.time.inDays', { count: 5 })          // plural: { one, other } chosen with Intl.PluralRules
 *   <T k="update.steps.download" values={{ button: <strong>…</strong>, file: 'x.apk' }} />   // React nodes inside
 * Outside components (zod messages, helpers): `translate('validation.email')` uses the current language; for zod
 * pass it lazily (`{ error: () => translate(...) }`, see lib/validation.ts) so the message follows later switches.
 * Dates: keep using lib/dates.ts (formatDate, formatDateTime, relativeDaysLabel, timeAgo…) — they follow the
 * language. Numbers: formatNumber(). Money: formatINR() (₹, Indian grouping, same in every language).
 * The whole app re-mounts below <LanguageRoot> on a switch, so every screen re-renders in the new language.
 *
 * ─── Adding page text (phase 2) ─────────────────────────────────────────────────────────────────────────────
 * One namespace per area, one file per namespace in each language:
 *   locales/en/member.ts  `export const member = { home: { greeting: 'Hi {name}' }, ... } as const;`
 *   locales/hi/member.ts  `export const member: Dictionary['member'] = { ... };`   (same keys, Hindi text)
 *   locales/mr/member.ts  `export const member: Dictionary['member'] = { ... };`   (same keys, Marathi text)
 * and register it in locales/{en,hi,mr}/index.ts. Namespaces: common, shell, status, update, language,
 * validation (phase 1); member.*, staff.*, admin.*, auth.* (phase 2; split big areas by page, e.g.
 * admin.members.*, admin.payments.*). Keys are camelCase by meaning, not by English wording.
 * Rules: hi/mr must have every English key (typecheck fails otherwise; i18n.test.ts also checks the
 * placeholders match and nothing is empty). Write short, everyday Hindi/Marathi; keep brand names (Rangade
 * Gymnasium, UPI, WhatsApp) and Western digits. Don't build sentences by concatenation — use placeholders.
 * Server error messages and WhatsApp/email templates are still English (templates per language: follow-up;
 * the user's choice is stored in profiles.preferred_language, null = never chosen = English).
 */
export {
  DEFAULT_LANGUAGE,
  LANGUAGES,
  LANGUAGE_STORAGE_KEY,
  formatNumber,
  getLanguage,
  hasKey,
  initLanguage,
  intlLocale,
  isLanguage,
  readStoredLanguage,
  setLanguage,
  subscribeLanguage,
  translate,
  translateIn,
} from './store';
export type { LanguageOption } from './store';
export { T, useLanguage, useT } from './react';
export type { Dictionary, Language, TFunction, TKey, TParams } from './types';
