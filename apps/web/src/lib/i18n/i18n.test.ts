import { act, renderHook } from '@testing-library/react';
import { z } from 'zod';
import { en } from './locales/en';
import hi from './locales/hi';
import mr from './locales/mr';
import { flatten, resetLanguageForTests } from './store';
import {
  LANGUAGE_STORAGE_KEY,
  formatNumber,
  getLanguage,
  initLanguage,
  setLanguage,
  translate,
  translateIn,
  useLanguage,
  useT,
} from './index';
import { formatDate, formatDateTime, monthLabel, relativeDaysLabel } from '@/lib/dates';
import { loginSchema, memberFormSchema } from '@/lib/validation';
import { resolveStatus } from '@/components/status-chip';

type Leaf = string | { one?: string; other: string };

const placeholders = (leaf: Leaf): string[] => {
  const texts = typeof leaf === 'string' ? [leaf] : [leaf.other, ...(leaf.one ? [leaf.one] : [])];
  return [...new Set(texts.flatMap((text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!)))].sort();
};

beforeEach(() => {
  localStorage.clear();
  resetLanguageForTests();
});

describe('dictionaries', () => {
  const english = flatten(en) as Map<string, Leaf>;

  it.each([['hi', hi], ['mr', mr]] as const)('%s has every English key, nothing extra, the same placeholders and no empty text', (_code, dictionary) => {
    const other = flatten(dictionary) as Map<string, Leaf>;
    expect([...other.keys()].filter((key) => !english.has(key))).toEqual([]);
    expect([...english.keys()].filter((key) => !other.has(key))).toEqual([]);
    for (const [key, message] of english) {
      const translated = other.get(key)!;
      expect({ key, placeholders: placeholders(translated) }).toEqual({ key, placeholders: placeholders(message) });
      expect(typeof translated).toBe(typeof message);
      const texts = typeof translated === 'string' ? [translated] : [translated.other, translated.one ?? 'x'];
      for (const text of texts) expect({ key, empty: text.trim() === '' }).toEqual({ key, empty: false });
    }
  });

  it('hi/mr are written in Devanagari (not left in English)', () => {
    for (const dictionary of [hi, mr]) {
      const flat = flatten(dictionary) as Map<string, Leaf>;
      const devanagari = [...flat.values()].filter((leaf) => /[ऀ-ॿ]/.test(typeof leaf === 'string' ? leaf : leaf.other));
      expect(devanagari.length / flat.size).toBeGreaterThan(0.9);
    }
  });
});

describe('translate', () => {
  it('defaults to English with interpolation and plurals', () => {
    expect(getLanguage()).toBe('en');
    expect(translate('common.save')).toBe('Save');
    expect(translate('shell.notificationsUnread', { count: 3 })).toBe('Notifications, 3 unread');
    expect(translate('common.time.inDays', { count: 1 })).toBe('In 1 day');
    expect(translate('common.time.inDays', { count: 12 })).toBe('In 12 days');
    expect(translate('common.toast.saved', { what: 'Plan' })).toBe('Plan saved');
  });

  it('formats numbers in placeholders with Indian grouping and Western digits', () => {
    expect(translate('common.pagination.range', { from: 1, to: 25, total: 150000 })).toBe('1–25 of 1,50,000');
    expect(formatNumber(1234567, 'mr')).toBe('12,34,567');
  });

  it('falls back to English until a dictionary is loaded, and to the key when nothing matches', () => {
    expect(translateIn('hi', 'common.save')).toBe('Save');
    expect(translateIn('hi', 'no.such.key')).toBe('no.such.key');
  });

  it('switches language, loading Hindi/Marathi on demand', async () => {
    await setLanguage('hi');
    expect(translate('common.save')).toBe('सेव करें');
    expect(translate('shell.notificationsUnread', { count: 2 })).toBe('सूचनाएँ, 2 नई');
    await setLanguage('mr');
    expect(translate('common.save')).toBe('सेव्ह करा');
    expect(translate('common.time.inDays', { count: 1 })).toBe('1 दिवसात');
    expect(translate('common.time.inDays', { count: 4 })).toBe('4 दिवसांत');
  });
});

describe('persistence and <html lang>', () => {
  it('remembers the choice on this device and sets the document language', async () => {
    await setLanguage('mr');
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('mr');
    expect(document.documentElement.lang).toBe('mr');
  });

  it('initLanguage applies the stored language and ignores junk', async () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'hi');
    await expect(initLanguage()).resolves.toBe('hi');
    expect(document.documentElement.lang).toBe('hi');
    resetLanguageForTests();
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'fr');
    await expect(initLanguage()).resolves.toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('persist: false leaves storage alone', async () => {
    await setLanguage('hi', { persist: false });
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();
  });
});

describe('useT / useLanguage', () => {
  it('re-renders with the new language', async () => {
    const { result } = renderHook(() => ({ t: useT(), language: useLanguage() }));
    expect(result.current.t('shell.signOut')).toBe('Sign out');
    await act(async () => { await setLanguage('hi'); });
    expect(result.current.language).toBe('hi');
    expect(result.current.t('shell.signOut')).toBe('साइन आउट');
    await act(async () => { await setLanguage('mr'); });
    expect(result.current.t('shell.member.tabs.membership')).toBe('मेंबरशिप');
  });
});

describe('shared helpers follow the language', () => {
  it('dates: English unchanged; Hindi/Marathi via Intl with Western digits', async () => {
    expect(formatDate('2026-12-05')).toBe('05 Dec 2026');
    expect(relativeDaysLabel(3)).toBe('In 3 days');
    await setLanguage('hi');
    const hindi = formatDate('2026-12-05');
    expect(hindi).toMatch(/05/);
    expect(hindi).toMatch(/2026/);
    expect(hindi).toMatch(/[ऀ-ॿ]/);
    expect(relativeDaysLabel(0)).toBe('आज');
    expect(formatDate('2026-12-05', 'yyyy-MM-dd')).toBe('2026-12-05');
    await setLanguage('mr');
    expect(formatDate('2026-12-05')).toMatch(/^05 .*2026$/);
    expect(formatDate('2026-12-05')).not.toMatch(/[०-९]/); // no Devanagari digits
    expect(monthLabel('2026-12')).toMatch(/26/);
    expect(formatDateTime('2026-12-05T04:30:00Z')).not.toMatch(/[०-९]/);
    expect(relativeDaysLabel(-1)).toBe('काल');
  });

  it('zod messages are resolved when the form validates', async () => {
    const issue = (schema: z.ZodType, value: unknown) => (schema.safeParse(value).error?.issues ?? []).map((i) => i.message);
    expect(issue(loginSchema, { email: 'x', password: 'longenough' })).toEqual(['Enter a valid email address']);
    await setLanguage('mr');
    expect(issue(loginSchema, { email: 'x', password: 'longenough' })).toEqual(['योग्य ईमेल पत्ता टाका']);
    expect(issue(memberFormSchema.pick({ full_name: true }), { full_name: '' })).toEqual(['सदस्याचे पूर्ण नाव टाका']);
  });

  it('status chips', async () => {
    expect(resolveStatus('expiring_soon', 'membership').label).toBe('Expiring soon');
    expect(resolveStatus('leave', 'attendance').label).toBe('On leave');
    expect(resolveStatus('something_new').label).toBe('Something new');
    await setLanguage('hi');
    expect(resolveStatus('paid', 'payment').label).toBe('भुगतान हुआ');
    expect(resolveStatus('leave', 'attendance').label).toBe('छुट्टी पर');
    expect(resolveStatus('something_new').label).toBe('Something new');
  });
});
