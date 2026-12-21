import { en } from './locales/en';
import type { Dictionary, Language, ParamValue, PluralMessage, TArgs, TFunction, TKey } from './types';

/**
 * Language store (framework-free): current language, loaded dictionaries, translate().
 * React reads it through useT() / useLanguage() (./react.tsx), which subscribe to changes; plain modules
 * (dates.ts, validation messages, status labels) call translate() and get the current language.
 */

export const LANGUAGE_STORAGE_KEY = 'rg:language';
export const DEFAULT_LANGUAGE: Language = 'en';

export interface LanguageOption {
  code: Language;
  /** Shown in the picker: each language in its own script. */
  nativeName: string;
  englishName: string;
}

export const LANGUAGES: readonly LanguageOption[] = [
  { code: 'en', nativeName: 'English', englishName: 'English' },
  { code: 'hi', nativeName: 'हिन्दी', englishName: 'Hindi' },
  { code: 'mr', nativeName: 'मराठी', englishName: 'Marathi' },
];

export function isLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'hi' || value === 'mr';
}

/** BCP 47 tag for Intl. Marathi defaults to Devanagari digits; the app keeps Western digits everywhere. */
export function intlLocale(language: Language = currentLanguage): string {
  return language === 'hi' ? 'hi-IN' : language === 'mr' ? 'mr-IN-u-nu-latn' : 'en-IN';
}

type Leaf = string | PluralMessage;
type FlatDictionary = Map<string, Leaf>;

// Hindi and Marathi are separate chunks, fetched only when chosen (English ships in the main bundle).
const loaders: Record<Exclude<Language, 'en'>, () => Promise<{ default: Dictionary }>> = {
  hi: () => import('./locales/hi'),
  mr: () => import('./locales/mr'),
};

function isPlural(value: unknown): value is PluralMessage {
  return typeof value === 'object' && value !== null && typeof (value as { other?: unknown }).other === 'string';
}

export function flatten(dictionary: object, prefix = '', into: FlatDictionary = new Map()): FlatDictionary {
  for (const [key, value] of Object.entries(dictionary)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string' || isPlural(value)) into.set(path, value);
    else if (typeof value === 'object' && value !== null) flatten(value, path, into);
  }
  return into;
}

const english = flatten(en);
const loaded = new Map<Language, FlatDictionary>([['en', english]]);
const pending = new Map<Language, Promise<FlatDictionary>>();
let currentLanguage: Language = DEFAULT_LANGUAGE;
const listeners = new Set<() => void>();

export function getLanguage(): Language {
  return currentLanguage;
}

export function subscribeLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function loadDictionary(language: Language): Promise<FlatDictionary> {
  const ready = loaded.get(language);
  if (ready) return Promise.resolve(ready);
  if (language === 'en') return Promise.resolve(english);
  let promise = pending.get(language);
  if (!promise) {
    promise = loaders[language]()
      .then((module) => {
        const flat = flatten(module.default);
        loaded.set(language, flat);
        return flat;
      })
      .finally(() => pending.delete(language));
    pending.set(language, promise);
  }
  return promise;
}

export function readStoredLanguage(): Language | null {
  try {
    const value = globalThis.localStorage?.getItem(LANGUAGE_STORAGE_KEY);
    return isLanguage(value) ? value : null;
  } catch {
    return null;
  }
}

function storeLanguage(language: Language) {
  try {
    globalThis.localStorage?.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    /* private mode / storage full: the choice still applies for this session */
  }
}

function applyDocumentLanguage(language: Language) {
  if (typeof document !== 'undefined') document.documentElement.lang = language;
}

/**
 * Switches the app language: loads the dictionary first (the screen never shows half-loaded text), then notifies
 * subscribers, sets <html lang> and remembers the choice on this device. Signed-in users' choice is also saved to
 * their profile by useChangeLanguage() (app/language.tsx).
 */
let languageSeq = 0;

export async function setLanguage(language: Language, options: { persist?: boolean } = {}): Promise<void> {
  const seq = ++languageSeq;
  await loadDictionary(language);
  if (seq !== languageSeq) return;
  if (options.persist !== false) storeLanguage(language);
  applyDocumentLanguage(language);
  if (language === currentLanguage) return;
  currentLanguage = language;
  listeners.forEach((listener) => listener());
}

/** Startup: applies the language remembered on this device (before sign-in). Never rejects. */
export async function initLanguage(): Promise<Language> {
  const stored = readStoredLanguage();
  try {
    await setLanguage(stored ?? DEFAULT_LANGUAGE, { persist: false });
  } catch {
    applyDocumentLanguage(DEFAULT_LANGUAGE);
  }
  return currentLanguage;
}

const pluralRules = new Map<Language, Intl.PluralRules>();
function pluralCategory(language: Language, count: number): Intl.LDMLPluralRule {
  let rules = pluralRules.get(language);
  if (!rules) {
    rules = new Intl.PluralRules(intlLocale(language));
    pluralRules.set(language, rules);
  }
  return rules.select(count);
}

const numberFormats = new Map<Language, Intl.NumberFormat>();
/** Grouped number in the current language's style (Western digits, Indian grouping: 1,00,000). */
export function formatNumber(value: number, language: Language = currentLanguage): string {
  let format = numberFormats.get(language);
  if (!format) {
    format = new Intl.NumberFormat(intlLocale(language), { maximumFractionDigits: 2 });
    numberFormats.set(language, format);
  }
  return format.format(value);
}

function interpolate(template: string, params: Record<string, ParamValue> | undefined, language: Language): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    if (value === undefined) return match;
    return typeof value === 'number' ? formatNumber(value, language) : value;
  });
}

function resolve(language: Language, key: string): Leaf | undefined {
  return loaded.get(language)?.get(key) ?? english.get(key);
}

/** Translates a key in a given language; missing hi/mr messages fall back to English, unknown keys to the key. */
export function translateIn(language: Language, key: string, params?: Record<string, ParamValue>): string {
  const message = resolve(language, key);
  if (message === undefined) return key;
  if (typeof message === 'string') return interpolate(message, params, language);
  const count = typeof params?.count === 'number' ? params.count : Number(params?.count ?? 0);
  const form = pluralCategory(language, count) === 'one' ? (message.one ?? message.other) : message.other;
  return interpolate(form, params, language);
}

/** Translates in the current language. Safe outside React (validation messages, status labels, dates). */
export const translate: TFunction = <K extends TKey>(key: K, ...args: TArgs<K>) =>
  translateIn(currentLanguage, key, args[0] as Record<string, ParamValue> | undefined);

/** For keys built at runtime (e.g. `status.${value}`): true when English has that message. */
export function hasKey(key: string): key is TKey {
  return english.has(key);
}

/** Tests only: back to English with nothing cached for hi/mr. */
export function resetLanguageForTests() {
  currentLanguage = DEFAULT_LANGUAGE;
  loaded.clear();
  loaded.set('en', english);
  pending.clear();
  applyDocumentLanguage(DEFAULT_LANGUAGE);
  listeners.forEach((listener) => listener());
}
