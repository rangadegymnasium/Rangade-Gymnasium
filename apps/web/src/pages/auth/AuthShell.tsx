import { useState } from 'react';
import type React from 'react';
import { useAuth } from '@/app/auth-context';
import { useDocumentTheme } from '@/hooks/useDocumentTheme';
import { Button, Dialog, cn } from '@/components/ui';

/**
 * Dark, centred auth canvas (Turbin mood): gym mark, headline, content card and privacy/terms links.
 * Used by Login, ResetPassword and ActivateAccount (outside the role layouts, so it sets its own theme).
 */
export function AuthShell({ title, subtitle, children, footer }: { title: React.ReactNode; subtitle?: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode }) {
  useDocumentTheme('dark');
  const { gymName } = useAuth();
  return (
    <div className="theme-dark relative flex min-h-dvh flex-col overflow-hidden bg-canvas text-fg">
      {/* Soft accent glows (decorative) */}
      <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 size-72 rounded-full bg-brand/15 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute -bottom-32 -left-24 size-80 rounded-full bg-teal/10 blur-3xl" />

      <main className="relative mx-auto flex w-full max-w-md flex-1 flex-col px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(2.5rem,calc(env(safe-area-inset-top)+1.5rem))]">
        <div className="mb-8 flex items-center gap-3">
          <span aria-hidden className="flex size-12 items-center justify-center rounded-2xl bg-brand font-display text-2xl font-bold text-ink shadow-[0_10px_30px_-10px_rgba(249,197,65,0.6)]">R</span>
          <div className="leading-tight">
            <p className="font-display text-lg font-bold tracking-tight">{gymName}</p>
            <p className="text-xs text-muted">Members, staff and owner</p>
          </div>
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
  const [open, setOpen] = useState<LegalDoc>(null);
  return (
    <>
      <p className={cn('text-center text-xs text-muted', className)}>
        By signing in you agree to the{' '}
        <button type="button" onClick={() => setOpen('terms')} className="focus-ring inline-flex min-h-11 items-center rounded px-1 font-semibold text-fg underline-offset-4 hover:underline">
          Terms of use
        </button>{' '}
        and acknowledge the{' '}
        <button type="button" onClick={() => setOpen('privacy')} className="focus-ring inline-flex min-h-11 items-center rounded px-1 font-semibold text-fg underline-offset-4 hover:underline">
          Privacy notice
        </button>
        .
      </p>
      <Dialog
        open={open !== null}
        onOpenChange={(next) => !next && setOpen(null)}
        title={open === 'terms' ? 'Terms of use' : 'Privacy notice'}
        footer={<Button onClick={() => setOpen(null)}>Close</Button>}
      >
        {open === 'terms' ? <TermsText /> : <PrivacyText />}
      </Dialog>
    </>
  );
}

export function PrivacyText() {
  return (
    <div className="space-y-3 pb-2 text-sm leading-relaxed text-muted">
      <p>
        <strong className="text-fg">What we collect.</strong> Your name, mobile number, optional email and address, emergency contact, membership,
        payment and invoice records, communication preferences and, only if you choose to share it, a health and safety declaration.
      </p>
      <p>
        <strong className="text-fg">Why.</strong> To run your membership, issue invoices and receipts, send service and fee reminders you have agreed to,
        and keep you safe while training.
      </p>
      <p>
        <strong className="text-fg">Who can see it.</strong> The gym owner and authorised staff, only as their role requires. Health details are
        restricted to specifically authorised people and never appear in messages, invoices or attendance screens.
      </p>
      <p>
        <strong className="text-fg">Service providers.</strong> We use hosting, email and WhatsApp providers to deliver the service. They process data
        only on our instructions.
      </p>
      <p>
        <strong className="text-fg">Your choices.</strong> You can correct your details, ask for a copy, withdraw consent for optional messages, or ask
        for deletion where the law allows. Some financial records must be kept for legal reasons. Use Profile → Privacy &amp; data in the app, or
        speak to the gym.
      </p>
    </div>
  );
}

function TermsText() {
  return (
    <div className="space-y-3 pb-2 text-sm leading-relaxed text-muted">
      <p>This app lets members view their membership and payment records, and lets the gym team run daily operations.</p>
      <p>Keep your sign-in details private. You are responsible for activity on your account. Tell the gym straight away if you think someone else has access.</p>
      <p>Membership fees, renewals, freezes and refunds follow the gym’s membership policy. Records in the app are maintained by the gym; contact the gym if something looks wrong.</p>
      <p>Accounts may be suspended if they are misused. Fitness and health information in the app is not medical advice.</p>
    </div>
  );
}
