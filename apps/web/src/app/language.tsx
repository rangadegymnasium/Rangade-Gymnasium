import { Fragment, useCallback, useEffect } from 'react';
import type React from 'react';
import { useAuth } from '@/app/auth-context';
import { api } from '@/lib/api/client';
import { getLanguage, isLanguage, setLanguage, translate, useLanguage, type Language } from '@/lib/i18n';
import { notify } from '@/components/toast';

/**
 * Keeps the app language in step with the signed-in user (profiles.preferred_language, SQL 11.12):
 *  - on sign-in, the saved choice wins and is applied (also remembered on this device for the next sign-in screen);
 *  - an account that never chose one adopts the language picked on this device before sign-in (saved to the profile).
 * Re-mounts its children when the language changes so every screen (dates, chips, pages) re-renders in it.
 */
export function LanguageRoot({ children }: { children: React.ReactNode }) {
  const language = useLanguage();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const saved = user?.preferred_language ?? null;

  useEffect(() => {
    if (!userId) return;
    if (isLanguage(saved)) {
      if (saved !== getLanguage()) void setLanguage(saved).catch(() => undefined);
    } else if (getLanguage() !== 'en') {
      void api.auth.setPreferredLanguage(getLanguage()).catch(() => undefined);
    }
  }, [userId, saved]);

  return <Fragment key={language}>{children}</Fragment>;
}

/**
 * Change the app language from a picker: applies it at once (and on this device), then saves it to the signed-in
 * user's profile. Resolves false if the profile save failed (the device keeps the new language).
 */
export function useChangeLanguage(): (language: Language) => Promise<boolean> {
  const { user, refresh } = useAuth();
  const signedIn = Boolean(user);
  return useCallback(async (language: Language) => {
    await setLanguage(language);
    if (!signedIn) return true;
    try {
      await api.auth.setPreferredLanguage(language);
      await refresh();
      notify.success(translate('language.changed'));
      return true;
    } catch {
      notify.error(translate('language.saveFailed'));
      return false;
    }
  }, [signedIn, refresh]);
}
