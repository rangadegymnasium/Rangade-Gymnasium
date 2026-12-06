import { useId, useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check, Globe, Languages } from 'lucide-react';
import { useChangeLanguage } from '@/app/language';
import { LANGUAGES, isLanguage, useLanguage, useT, type Language } from '@/lib/i18n';
import { cn } from './cn';

function nativeName(code: Language): string {
  return LANGUAGES.find((option) => option.code === code)?.nativeName ?? code;
}

/**
 * "App language" block for profile/settings screens: three choices, each shown in its own script
 * (English, हिन्दी, मराठी). Saves to the signed-in user's profile and to this device.
 */
export function LanguageSection({ className }: { className?: string }) {
  const t = useT();
  const language = useLanguage();
  const changeLanguage = useChangeLanguage();
  const [busy, setBusy] = useState<Language | null>(null);
  const headingId = useId();
  const choose = async (next: Language) => {
    if (next === language || busy) return;
    setBusy(next);
    try {
      await changeLanguage(next);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section aria-labelledby={headingId} data-testid="language-section" className={cn('rounded-3xl border border-line bg-surface p-4 sm:p-5', className)}>
      <div className="flex items-center gap-3">
        <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-raised text-fg">
          <Languages className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={headingId} className="text-[15px] font-semibold">{t('language.title')}</h2>
          <p className="text-sm text-muted">{t('language.description')}</p>
        </div>
      </div>
      <div role="radiogroup" aria-labelledby={headingId} className="mt-3 grid grid-cols-3 gap-2">
        {LANGUAGES.map((option) => {
          const selected = option.code === language;
          return (
            <button
              key={option.code}
              type="button"
              role="radio"
              aria-checked={selected}
              lang={option.code}
              disabled={busy !== null && busy !== option.code}
              onClick={() => void choose(option.code)}
              className={cn(
                'focus-ring flex min-h-12 items-center justify-center gap-1.5 rounded-2xl border px-2 text-[15px] font-semibold leading-snug transition-colors disabled:opacity-60',
                selected ? 'border-brand bg-brand text-ink' : 'border-line bg-surface-raised text-fg hover:border-brand/60',
              )}
            >
              {selected && <Check aria-hidden className="size-4 shrink-0" />}
              <span className="truncate">{option.nativeName}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** Small globe selector for the sign-in screens (before sign-in the choice is kept on this device). */
export function LanguageMenu({ className }: { className?: string }) {
  const t = useT();
  const language = useLanguage();
  const changeLanguage = useChangeLanguage();
  const theme = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light' ? 'theme-light' : 'theme-dark';
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          data-testid="language-menu"
          className={cn('focus-ring inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line px-3 text-sm font-medium text-fg hover:bg-surface-raised', className)}
        >
          <Globe aria-hidden className="size-4 text-muted" />
          <span className="sr-only">{t('language.change')}: </span>
          <span lang={language}>{nativeName(language)}</span>
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className={cn(theme, 'z-[70] min-w-40 rounded-2xl border border-line bg-surface p-1.5 text-fg shadow-lift animate-fade-in')}>
          <LanguageMenuRadioItems value={language} onChange={(next) => void changeLanguage(next)} label={t('language.label')} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Language choices as radio items inside a Radix dropdown menu (sign-in globe menu, admin account menu). */
export function LanguageMenuRadioItems({ value, onChange, label }: { value: Language; onChange: (language: Language) => void; label: string }) {
  return (
    <>
      <DropdownMenu.Label className="px-3 py-1.5 text-xs text-muted">{label}</DropdownMenu.Label>
      <DropdownMenu.RadioGroup value={value} onValueChange={(next) => { if (isLanguage(next)) onChange(next); }}>
        {LANGUAGES.map((option) => (
          <DropdownMenu.RadioItem
            key={option.code}
            value={option.code}
            lang={option.code}
            className="flex min-h-10 cursor-pointer items-center gap-2 rounded-xl px-3 text-sm outline-none data-[highlighted]:bg-surface-raised"
          >
            <span className="flex size-4 items-center justify-center">
              <DropdownMenu.ItemIndicator><Check aria-hidden className="size-4" /></DropdownMenu.ItemIndicator>
            </span>
            {option.nativeName}
          </DropdownMenu.RadioItem>
        ))}
      </DropdownMenu.RadioGroup>
    </>
  );
}
