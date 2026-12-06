import { useState } from 'react';
import type React from 'react';
import { useAuth } from '@/app/auth-context';
import { useDocumentTheme } from '@/hooks/useDocumentTheme';
import { Button, Dialog, cn } from '@/components/ui';
import { BrandLogo } from '@/components/brand-logo';
import { LanguageMenu } from '@/components/language-picker';
import { T, translateIn, useLanguage, useT } from '@/lib/i18n';

/**
 * Dark, centred auth canvas (Turbin mood): gym mark, headline, content card and privacy/terms links.
 * Used by Login, ResetPassword and ActivateAccount (outside the role layouts, so it sets its own theme).
 */
export function AuthShell({ title, subtitle, children, footer }: { title: React.ReactNode; subtitle?: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode }) {
  useDocumentTheme('dark');
  const t = useT();
  const { gymName } = useAuth();
  return (
    <div className="theme-dark relative flex min-h-dvh flex-col overflow-hidden bg-canvas text-fg">
      {/* Soft accent glows (decorative) */}
      <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 size-72 rounded-full bg-brand/15 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute -bottom-32 -left-24 size-80 rounded-full bg-teal/10 blur-3xl" />

      <main className="relative mx-auto flex w-full max-w-md flex-1 flex-col px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(2.5rem,calc(env(safe-area-inset-top)+1.5rem))]">
        <div className="mb-8 flex items-center gap-3">
          <BrandLogo eager className="size-16 drop-shadow-[0_10px_24px_rgba(0,0,0,0.55)]" />
          <div className="min-w-0 flex-1 leading-tight">
            <p className="font-display text-lg font-bold tracking-tight">{gymName}</p>
            <p className="text-xs text-muted">{t('auth.shell.audience')}</p>
          </div>
          <LanguageMenu className="shrink-0 self-start" />
        </div>

        <h1 className="font-display text-[2rem] font-bold leading-[1.1] tracking-tight">{title}</h1>
        {subtitle && <p className="mt-2 text-[15px] leading-relaxed text-muted">{subtitle}</p>}

        <div className="mt-7 rounded-[28px] border border-white/5 bg-surface p-5 shadow-card sm:p-6">{children}</div>

        {footer && <div className="mt-5">{footer}</div>}

        <div className="mt-auto pt-8">
          <LegalLinks />
        </div>
      </main>
    </div>
  );
}

type LegalDoc = 'privacy' | 'terms' | null;

export function LegalLinks({ className }: { className?: string }) {
  const t = useT();
  const [open, setOpen] = useState<LegalDoc>(null);
  const linkClass = 'focus-ring inline-flex min-h-11 items-center rounded px-1 font-semibold text-fg underline-offset-4 hover:underline';
  return (
    <>
      <p className={cn('text-center text-xs text-muted', className)}>
        <T
          k="auth.shell.legal"
          values={{
            terms: <button type="button" onClick={() => setOpen('terms')} className={linkClass}>{t('auth.shell.terms')}</button>,
            privacy: <button type="button" onClick={() => setOpen('privacy')} className={linkClass}>{t('auth.shell.privacy')}</button>,
          }}
        />
      </p>
      <Dialog
        open={open !== null}
        onOpenChange={(next) => !next && setOpen(null)}
        title={open === 'terms' ? t('auth.shell.terms') : t('auth.shell.privacy')}
        footer={<Button onClick={() => setOpen(null)}>{t('common.close')}</Button>}
      >
        {open === 'terms' ? <TermsText /> : <PrivacyText localized />}
      </Dialog>
    </>
  );
}

const PRIVACY_SECTIONS = [
  ['auth.privacy.collectTitle', 'auth.privacy.collect'],
  ['auth.privacy.whyTitle', 'auth.privacy.why'],
  ['auth.privacy.whoTitle', 'auth.privacy.who'],
  ['auth.privacy.providersTitle', 'auth.privacy.providers'],
  ['auth.privacy.choicesTitle', 'auth.privacy.choices'],
] as const;

/** Privacy notice text. English unless `localized` (the public landing page stays English for SEO). */
export function PrivacyText({ localized = false }: { localized?: boolean }) {
  const language = useLanguage();
  const lang = localized ? language : 'en';
  return (
    <div className="space-y-3 pb-2 text-sm leading-relaxed text-muted">
      {PRIVACY_SECTIONS.map(([title, body]) => (
        <p key={title}>
          <strong className="text-fg">{translateIn(lang, title)}</strong> {translateIn(lang, body)}
        </p>
      ))}
    </div>
  );
}

function TermsText() {
  const t = useT();
  return (
    <div className="space-y-3 pb-2 text-sm leading-relaxed text-muted">
      <p>{t('auth.terms.app')}</p>
      <p>{t('auth.terms.private')}</p>
      <p>{t('auth.terms.fees')}</p>
      <p>{t('auth.terms.misuse')}</p>
    </div>
  );
}
