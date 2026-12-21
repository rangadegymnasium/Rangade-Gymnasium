import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight, BellRing, CalendarCheck, ChevronRight, Clock, CreditCard, FileText, LogIn, Mail, MapPin, Menu,
  MessageCircle, Phone, QrCode, ShieldCheck, X,
} from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { useDocumentTheme } from '@/hooks/useDocumentTheme';
import { api } from '@/lib/api/client';
import { formatINR } from '@/lib/money';
import { GYM_FACTS, SECOND_BRANCH, mapsLink, telLink, whatsappLink } from '@/lib/gym-facts';
import { AREAS_SERVED, LANDING_FAQ } from '@/lib/seo';
import { Button, Dialog, cn } from '@/components/ui';
import { PrivacyText } from '@/pages/auth/AuthShell';
import type { PublicSiteProfile } from '@/types/public-site';
import type { UserRole } from '@/types/domain';
import { DownloadsSection } from './downloads';
import { PhoneMockup } from './phone-mockup';
import { Reveal, Section, SectionHeading, buttonClass } from './ui';
import { useLandingSeo } from './use-landing-seo';
import { BrandLogo } from '@/components/brand-logo';

export const publicSiteQueryKey = ['public-site', 'profile'] as const;

const roleHome = (role: UserRole) => (role === 'admin' ? '/admin' : role === 'staff' ? '/staff' : '/member');

const OFFERS_TEXT = 'Hello Rangade Gymnasium, I would like to know the current membership fees and any offers. Please share the details.';

/** Contact facts: live profile when loaded, verified constants otherwise. */
function contactFrom(profile: PublicSiteProfile | undefined) {
  return {
    name: profile?.display_name || GYM_FACTS.name,
    line1: profile?.address_line1 || GYM_FACTS.addressLine1,
    line2: profile ? profile.address_line2 : GYM_FACTS.addressLine2,
    city: profile?.city || GYM_FACTS.city,
    state: profile?.state || GYM_FACTS.state,
    postal: profile?.postal_code || GYM_FACTS.postalCode,
    phone: profile?.phone || GYM_FACTS.phoneE164,
    email: profile?.email || GYM_FACTS.email,
    whatsapp: profile?.whatsapp || GYM_FACTS.whatsappDigits,
    hours: profile?.opening_hours ?? null,
  };
}

function formatPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  return phone;
}

/* Header ------------------------------------------------------------- */

function Header({ showPlans }: { showPlans: boolean }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  const nav = [
    { href: '#why', label: 'Why Rangade' },
    ...(showPlans ? [{ href: '#plans', label: 'Plans' }] : []),
    { href: '#app', label: 'Member app' },
    { href: '#download', label: 'Download' },
    { href: '#faq', label: 'FAQ' },
    { href: '#contact', label: 'Contact' },
  ];
  const account = user
    ? <Link to={roleHome(user.role)} className={buttonClass('primary', 'px-4')}>Open app <ArrowRight aria-hidden className="size-4" /></Link>
    : <Link to="/login" className={buttonClass('primary', 'px-4')}><LogIn aria-hidden className="size-4" /> Login</Link>;
  return (
    <header
      className={cn(
        'sticky top-[var(--demo-banner-h,0px)] z-40 border-b pt-[env(safe-area-inset-top)] transition-colors duration-300',
        scrolled || open ? 'border-white/10 bg-canvas/85 backdrop-blur-md' : 'border-transparent bg-transparent',
      )}
    >
      <div className="mx-auto flex min-h-16 w-full max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-5 py-2.5 sm:px-8">
        {/* Name from content, not aria-label, so it always contains the visible text (WCAG 2.5.3). */}
        <a href="#top" className="focus-ring flex min-h-11 items-center gap-2.5 rounded-xl">
          <BrandLogo eager className="size-10" />
          <span className="font-display text-base font-bold tracking-tight text-fg">Rangade <span className="sr-only text-muted sm:not-sr-only sm:inline">Gymnasium</span><span className="sr-only">, back to top</span></span>
        </a>
        <nav aria-label="Sections" className="ml-auto hidden items-center gap-1 lg:flex">
          {nav.map((item) => (
            <a key={item.href} href={item.href} className="focus-ring rounded-full px-3 py-2 text-sm font-medium text-muted transition-colors hover:text-fg">{item.label}</a>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2 lg:ml-2">
          {account}
          <button
            type="button"
            className="focus-ring flex size-11 items-center justify-center rounded-full text-fg hover:bg-white/[0.06] lg:hidden"
            aria-expanded={open}
            aria-controls="landing-mobile-nav"
            aria-label={open ? 'Close menu' : 'Open menu'}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X aria-hidden className="size-5" /> : <Menu aria-hidden className="size-5" />}
          </button>
        </div>
      </div>
      {open && (
        <nav id="landing-mobile-nav" aria-label="Sections" className="border-t border-white/10 px-5 pb-4 lg:hidden">
          <ul className="mx-auto max-w-6xl py-2">
            {nav.map((item) => (
              <li key={item.href}>
                <a href={item.href} onClick={() => setOpen(false)} className="focus-ring flex min-h-touch items-center justify-between rounded-xl px-2 text-[15px] font-medium text-fg">
                  {item.label}<ChevronRight aria-hidden className="size-4 text-muted" />
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </header>
  );
}

/* Hero --------------------------------------------------------------- */

function Hero({ phone }: { phone: string }) {
  const { user } = useAuth();
  return (
    <section aria-labelledby="hero-title" className="relative overflow-hidden px-5 pb-16 pt-10 sm:px-8 sm:pb-24 sm:pt-16">
      <div aria-hidden className="pointer-events-none absolute -right-32 -top-40 size-[34rem] rounded-full bg-brand/[0.12] blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute -left-40 top-40 size-[28rem] rounded-full bg-teal/[0.10] blur-3xl" />
      <div className="relative mx-auto grid w-full max-w-6xl grid-cols-1 items-center gap-12 md:grid-cols-[1.15fr_0.85fr] md:gap-8 lg:gap-12">
        <div className="motion-safe:animate-fade-up">
          <BrandLogo eager className="mb-6 size-24 drop-shadow-[0_18px_40px_rgba(0,0,0,0.6)] sm:size-32" />
          <p className="mb-5 inline-flex max-w-full items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-muted">
            <MapPin aria-hidden className="size-3.5 shrink-0 text-brand" /> 2 branches · Damodar Nagar &amp; Achole Road, Nalasopara East
          </p>
          <h1 id="hero-title" className="break-words font-display text-[2.6rem] font-bold leading-[1.02] tracking-tight text-fg sm:text-6xl lg:text-[4.25rem]">
            Train stronger, <span className="text-brand">right here</span> in Nalasopara East.
          </h1>
          <p className="mt-6 max-w-xl text-base leading-relaxed text-muted sm:text-lg">
            Two neighbourhood gyms in Nalasopara East, Vasai-Virar: <strong className="font-semibold text-fg">Rangade Gymnasium</strong> in
            Damodar Nagar and <strong className="font-semibold text-fg">Rangade Fitness Point</strong> on Achole Road, Oswal Nagari. Walk in,
            call us to join, and keep your membership, payments and receipts in the Rangade app.
          </p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <a href={telLink(phone)} className={buttonClass('primary', 'whitespace-nowrap px-6 py-3 text-base')}>
              <Phone aria-hidden className="size-5" /> Join — call us
            </a>
            {user ? (
              <Link to={roleHome(user.role)} className={buttonClass('secondary', 'whitespace-nowrap px-6 py-3 text-base')}>Open app <ArrowRight aria-hidden className="size-5" /></Link>
            ) : (
              <Link to="/login" className={buttonClass('secondary', 'whitespace-nowrap px-6 py-3 text-base')}><LogIn aria-hidden className="size-5" /> Member login</Link>
            )}
          </div>
          <p className="mt-5 text-sm text-muted">
            Prefer chat?{' '}
            <a href={whatsappLink(GYM_FACTS.whatsappDigits)} target="_blank" rel="noopener noreferrer" className="focus-ring inline-flex min-h-11 items-center rounded font-semibold text-mint underline-offset-4 hover:underline">
              Message us on WhatsApp
            </a>
          </p>
        </div>
        <div className="flex justify-center md:justify-end">
          <PhoneMockup />
        </div>
      </div>
    </section>
  );
}

/* Why ---------------------------------------------------------------- */

const REASONS = [
  { icon: CalendarCheck, tone: 'text-brand', title: 'Membership at a glance', body: 'See your plan, start and end dates and days left in the app — no paper card to lose.' },
  { icon: QrCode, tone: 'text-teal', title: 'Pay by UPI', body: 'Renew with any UPI app. The gym checks the payment and your receipt appears in the app.' },
  { icon: BellRing, tone: 'text-mint', title: 'WhatsApp reminders', body: 'Friendly renewal and fee reminders from the gym’s own WhatsApp number. Opt out any time.' },
  { icon: FileText, tone: 'text-brand', title: 'Receipts & invoices', body: 'Every payment gets a receipt and invoice you can open or download whenever you need it.' },
  { icon: ShieldCheck, tone: 'text-teal', title: 'Your data, protected', body: 'Health details are seen only by people the owner authorises, and never sent in messages.' },
  { icon: MessageCircle, tone: 'text-mint', title: 'Easy to reach', body: 'Questions about plans or timings? Call or WhatsApp the front desk and talk to a real person.' },
] as const;

function WhySection() {
  return (
    <Section id="why" labelledBy="why-title">
      <SectionHeading id="why-title" eyebrow="Why Rangade" title="Focus on training. We keep the paperwork simple." intro="A local gym with a modern membership experience — everything about your membership in one place." />
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {REASONS.map((reason, index) => (
          <li key={reason.title}>
            <Reveal delay={(index % 3) * 80} className="h-full">
              <div className="group h-full rounded-[24px] border border-white/[0.06] bg-surface p-6 transition-colors duration-300 hover:border-white/15">
                <span aria-hidden className="mb-5 flex size-12 items-center justify-center rounded-2xl bg-white/[0.05]">
                  <reason.icon className={cn('size-6', reason.tone)} />
                </span>
                <h3 className="font-display text-lg font-bold text-fg">{reason.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{reason.body}</p>
              </div>
            </Reveal>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/* Plans -------------------------------------------------------------- */

function PlansSection({ profile, loading }: { profile: PublicSiteProfile | undefined; loading: boolean }) {
  const plans = profile?.plans ?? [];
  if (!loading && (!profile?.show_plans || plans.length === 0)) return null;
  return (
    <Section id="plans" labelledBy="plans-title" className="bg-ink-900/60">
      <SectionHeading id="plans-title" eyebrow="Membership" title="Simple plans, clear prices" intro="Current membership fees. Visit or message us to join — the front desk will set up your membership and app sign-in." />
      {loading ? (
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Loading plans">
          {[0, 1, 2].map((i) => (
            <li key={i} className="h-44 rounded-[24px] border border-white/[0.06] bg-surface p-6">
              <div className="skeleton h-4 w-24 rounded" /><div className="skeleton mt-6 h-9 w-32 rounded" /><div className="skeleton mt-4 h-3 w-20 rounded" />
            </li>
          ))}
        </ul>
      ) : (
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {plans.map((plan, index) => (
            <li key={`${plan.name}-${index}`}>
              <Reveal delay={(index % 3) * 80} className="h-full">
                <div className="flex h-full flex-col rounded-[24px] border border-white/[0.06] bg-surface p-6">
                  <p className="text-sm font-semibold text-muted">{plan.name}</p>
                  <p className="mt-4 break-words font-display text-4xl font-bold tracking-tight text-fg tabular">{formatINR(plan.price_minor)}</p>
                  <p className="mt-1 text-sm text-muted">
                    for {plan.duration_label}{plan.tax_inclusive ? '' : ' · + GST'}
                  </p>
                </div>
              </Reveal>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-8 flex flex-col items-start gap-3 sm:flex-row sm:items-center">
        <a href={whatsappLink(profile?.whatsapp, OFFERS_TEXT)} target="_blank" rel="noopener noreferrer" className={buttonClass('secondary')}>
          <MessageCircle aria-hidden className="size-4" /> Ask about current offers
        </a>
        <p className="text-xs text-muted">Prices in Indian rupees. Fees may change — the front desk confirms the final amount when you join.</p>
      </div>
    </Section>
  );
}

/* Member app --------------------------------------------------------- */

const APP_POINTS = [
  { icon: CalendarCheck, text: 'Membership status, dates and days remaining' },
  { icon: CreditCard, text: 'Pay or renew with UPI, then track verification' },
  { icon: FileText, text: 'Invoices and receipts, ready to download' },
  { icon: BellRing, text: 'Renewal reminders and gym notices' },
] as const;

function AppSection() {
  return (
    <Section id="app" labelledBy="app-title">
      <div className="grid grid-cols-1 items-center gap-12 md:grid-cols-2 md:gap-8 lg:gap-12">
        <Reveal className="order-2 flex justify-center md:order-1">
          <PhoneMockup variant="payments" />
        </Reveal>
        <div className="order-1 min-w-0 md:order-2">
          <SectionHeading id="app-title" eyebrow="Member app" title="Your membership, in your pocket" intro="When you join, the gym creates your account and sends you a sign-in link. Then everything is one tap away." />
          <ul className="space-y-3">
            {APP_POINTS.map((point) => (
              <li key={point.text} className="flex items-center gap-3 rounded-2xl border border-white/[0.06] bg-surface px-4 py-3 text-[15px] text-fg">
                <point.icon aria-hidden className="size-5 shrink-0 text-brand" />{point.text}
              </li>
            ))}
          </ul>
          <p className="mt-6 text-sm text-muted">Already a member? <Link to="/login" className="focus-ring inline-flex min-h-11 items-center rounded font-semibold text-brand underline-offset-4 hover:underline">Sign in</Link></p>
        </div>
      </div>
    </Section>
  );
}

/* FAQ ---------------------------------------------------------------- */

/** Same questions and answers as the FAQPage JSON-LD (lib/seo.ts): structured data must match visible text. */
function FaqSection() {
  return (
    <Section id="faq" labelledBy="faq-title">
      <SectionHeading id="faq-title" eyebrow="Questions" title="Gym in Nalasopara East: common questions" intro={`Serving ${AREAS_SERVED.slice(0, -1).join(', ')} and ${AREAS_SERVED[AREAS_SERVED.length - 1]}.`} />
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
        {LANDING_FAQ.map(({ q, a }) => (
          <details key={q} className="group min-w-0 rounded-[20px] border border-white/[0.06] bg-surface px-5 py-1 open:border-white/15">
            <summary className="focus-ring flex min-h-touch cursor-pointer list-none items-center justify-between gap-4 rounded-lg py-3 font-display text-base font-semibold text-fg [&::-webkit-details-marker]:hidden">
              <span role="heading" aria-level={3} className="min-w-0 text-base font-semibold">{q}</span>
              <ArrowRight aria-hidden className="size-4 shrink-0 text-brand transition-transform group-open:rotate-90" />
            </summary>
            <p className="pb-4 text-[15px] leading-relaxed text-muted">{a}</p>
          </details>
        ))}
      </div>
    </Section>
  );
}

/* Contact ------------------------------------------------------------ */

function ContactSection({ profile }: { profile: PublicSiteProfile | undefined }) {
  const c = contactFrom(profile);
  const addressParts = [c.line1, c.line2, c.city, `${c.state} ${c.postal}`];
  const tiles = [
    { icon: Phone, label: 'Call', value: formatPhone(c.phone), href: telLink(c.phone), external: false },
    { icon: MessageCircle, label: 'WhatsApp', value: 'Chat with the front desk', href: whatsappLink(c.whatsapp), external: true },
    { icon: Mail, label: 'Email', value: c.email, href: `mailto:${c.email}`, external: false },
  ];
  return (
    <Section id="contact" labelledBy="contact-title" className="bg-ink-900/60">
      <SectionHeading id="contact-title" eyebrow="Visit us" title="Come say hello" intro="Drop in, call or message — we’ll help you choose a plan and get started." />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.1fr_0.9fr]">
        <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
        <Reveal className="h-full min-w-0">
          <address className="flex h-full flex-col rounded-[24px] border border-white/[0.06] bg-surface p-5 not-italic sm:p-6">
            <span aria-hidden className="mb-5 flex size-12 items-center justify-center rounded-2xl bg-brand text-ink"><MapPin className="size-6" /></span>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted">Main branch</p>
            <p className="font-display text-xl font-bold text-fg">{c.name}</p>
            <p className="mt-2 text-[15px] leading-relaxed text-muted">
              {addressParts.filter(Boolean).map((part, i) => <span key={i} className="block">{part}</span>)}
            </p>
            <p className="mt-4 flex items-start gap-2 text-sm text-muted">
              <Clock aria-hidden className="mt-0.5 size-4 shrink-0 text-mint" />
              <span className="whitespace-pre-line">{c.hours ?? 'Call or WhatsApp us for current timings.'}</span>
            </p>
            <a href={mapsLink(addressParts)} target="_blank" rel="noopener noreferrer" className={buttonClass('secondary', 'mt-auto self-start')}>
              Open in Maps <ArrowRight aria-hidden className="size-4" />
            </a>
          </address>
        </Reveal>
        <Reveal className="h-full min-w-0" delay={80}>
          <address className="flex h-full flex-col rounded-[24px] border border-white/[0.06] bg-surface p-5 not-italic sm:p-6">
            <span aria-hidden className="mb-5 flex size-12 items-center justify-center rounded-2xl bg-brand text-ink"><MapPin className="size-6" /></span>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted">Second branch</p>
            <p className="font-display text-xl font-bold text-fg">{SECOND_BRANCH.name}</p>
            <p className="mt-2 text-[15px] leading-relaxed text-muted">
              {[...SECOND_BRANCH.lines, `${SECOND_BRANCH.city} ${SECOND_BRANCH.postalCode}`, SECOND_BRANCH.state].map((part) => <span key={part} className="block">{part}</span>)}
            </p>
            <a
              href={mapsLink([...SECOND_BRANCH.lines, SECOND_BRANCH.city, `${SECOND_BRANCH.state} ${SECOND_BRANCH.postalCode}`], SECOND_BRANCH.name)}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonClass('secondary', 'mt-auto self-start')}
            >
              Open in Maps<span className="sr-only">: {SECOND_BRANCH.name}</span> <ArrowRight aria-hidden className="size-4" />
            </a>
          </address>
        </Reveal>
        </div>
        <ul className="grid min-w-0 grid-cols-1 grid-rows-3 gap-4">
          {tiles.map((tile, index) => (
            <li key={tile.label} className="min-w-0">
              <Reveal delay={index * 80} className="h-full">
                <a
                  href={tile.href}
                  {...(tile.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                  className="focus-ring group flex h-full items-center gap-4 rounded-[24px] border border-white/[0.06] bg-surface p-5 transition-colors hover:border-white/20"
                >
                  <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-white/[0.05]"><tile.icon className="size-5 text-brand" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-semibold uppercase tracking-wider text-muted">{tile.label}</span>
                    <span className="block truncate font-display text-lg font-bold text-fg">{tile.value}</span>
                  </span>
                  <ChevronRight aria-hidden className="size-5 text-muted transition-transform group-hover:translate-x-0.5" />
                </a>
              </Reveal>
            </li>
          ))}
        </ul>
      </div>
    </Section>
  );
}

/* Footer ------------------------------------------------------------- */

type LegalDoc = 'privacy' | 'terms' | null;

function WebsiteTerms() {
  return (
    <div className="space-y-3 pb-2 text-sm leading-relaxed text-muted">
      <p>This website gives general information about Rangade Gymnasium and links to the member app. It does not sell memberships online.</p>
      <p>Membership fees, offers, renewals, freezes and refunds follow the gym’s membership policy, confirmed at the front desk when you join. Prices shown here may change.</p>
      <p>The member app is for members, staff and the owner of Rangade Gymnasium. Keep your sign-in details private; accounts may be suspended if misused.</p>
      <p>Fitness information is not medical advice. Speak to a doctor before starting a new exercise programme if you have a health condition.</p>
    </div>
  );
}

function Footer({ contact }: { contact: ReturnType<typeof contactFrom> }) {
  const [doc, setDoc] = useState<LegalDoc>(null);
  const year = new Date().getFullYear();
  return (
    <footer className="border-t border-white/10 px-5 pb-[max(2rem,env(safe-area-inset-bottom))] pt-12 sm:px-8">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <BrandLogo className="size-12" />
            <span className="font-display text-base font-bold text-fg">{contact.name}</span>
          </div>
          <p className="mt-3 max-w-xs text-sm text-muted">{[contact.line1, contact.line2, contact.city].filter(Boolean).join(', ')}, {contact.state} {contact.postal}</p>
          <p className="mt-3 max-w-xs text-sm text-muted">
            <span className="font-semibold text-fg">{SECOND_BRANCH.name}</span>
            <span className="block">{SECOND_BRANCH.lines.join(', ')}, {SECOND_BRANCH.city} {SECOND_BRANCH.postalCode}, {SECOND_BRANCH.state}</span>
          </p>
        </div>
        {/* min-h-touch: footer links are stand-alone tap targets on phones (44px). */}
        <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
          <Link to="/login" className="focus-ring inline-flex min-h-touch items-center rounded font-semibold text-fg hover:text-brand">Member login</Link>
          <a href="#download" className="focus-ring inline-flex min-h-touch items-center rounded text-muted hover:text-fg">Download the app</a>
          <button type="button" onClick={() => setDoc('privacy')} className="focus-ring inline-flex min-h-touch items-center rounded text-muted hover:text-fg">Privacy notice</button>
          <button type="button" onClick={() => setDoc('terms')} className="focus-ring inline-flex min-h-touch items-center rounded text-muted hover:text-fg">Terms of use</button>
        </nav>
      </div>
      <p className="mx-auto mt-10 w-full max-w-6xl text-xs text-subtle">© {year} {GYM_FACTS.legalName}. All rights reserved.</p>
      <Dialog
        open={doc !== null}
        onOpenChange={(next) => !next && setDoc(null)}
        title={doc === 'terms' ? 'Terms of use' : 'Privacy notice'}
        footer={<Button onClick={() => setDoc(null)}>Close</Button>}
      >
        {doc === 'terms' ? <WebsiteTerms /> : (
          <>
            <p className="mb-3 text-sm leading-relaxed text-muted">
              <strong className="text-fg">This website</strong> does not use advertising trackers and does not ask for personal details. The
              member app handles your information as follows:
            </p>
            <PrivacyText />
          </>
        )}
      </Dialog>
    </footer>
  );
}

/* Page --------------------------------------------------------------- */

/** Public landing page at "/" (web only; native app and installed PWA go straight to sign-in). */
export default function Landing() {
  useDocumentTheme('dark');
  useLandingSeo();
  const profile = useQuery({
    queryKey: publicSiteQueryKey,
    queryFn: () => api.publicSite.profile(),
    staleTime: 5 * 60_000,
    retry: 1,
    meta: { silentError: true },
  });
  const data = profile.data;
  const contact = contactFrom(data);
  // Plans nav link only when plans are (or may be) shown.
  const showPlans = profile.isPending || Boolean(data?.show_plans && data.plans.length > 0);

  return (
    <div id="top" className="theme-dark min-h-dvh bg-canvas font-sans text-fg">
      <a href="#main" className="focus-ring sr-only z-50 rounded-full bg-brand px-4 py-2 font-semibold text-ink focus:not-sr-only focus:fixed focus:left-4 focus:top-4">
        Skip to content
      </a>
      <Header showPlans={showPlans} />
      <main id="main">
        <Hero phone={contact.phone} />
        <WhySection />
        <PlansSection profile={data} loading={profile.isPending} />
        <AppSection />
        <DownloadsSection profile={data} />
        <FaqSection />
        <ContactSection profile={data} />
      </main>
      <Footer contact={contact} />
    </div>
  );
}
