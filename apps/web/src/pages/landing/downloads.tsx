import { useMemo, useState, useSyncExternalStore } from 'react';
import type React from 'react';
import { Download, MonitorSmartphone, MoreVertical, PlusSquare, Share, Smartphone, Tablet } from 'lucide-react';
import { Button, Dialog, cn, toast } from '@/components/ui';
import type { PublicSiteProfile } from '@/types/public-site';
import { installPromptStore } from './app-mode';
import { detectPlatform, downloadButtons, type DownloadButtonModel, type DevicePlatform } from './download-options';
import { Reveal, Section, SectionHeading } from './ui';

function usePlatform(): DevicePlatform {
  return useMemo(() => (typeof navigator === 'undefined' ? 'desktop' : detectPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0)), []);
}

function useCanPromptInstall(): boolean {
  return useSyncExternalStore(installPromptStore.subscribe, () => installPromptStore.get() !== null, () => false);
}

type Sheet = 'android' | 'ios' | null;

/** Generic (non-trademark) store-style button. */
function StoreButton({ model, onAction }: { model: DownloadButtonModel; onAction: (model: DownloadButtonModel) => void }) {
  const Icon = model.id === 'ios' ? (model.action.type === 'instructions' ? PlusSquare : Tablet) : model.action.type === 'link' ? Download : Smartphone;
  const inner = (
    <>
      <span aria-hidden className={cn('flex size-11 shrink-0 items-center justify-center rounded-xl', model.recommended ? 'bg-ink/10' : 'bg-white/[0.06]')}>
        <Icon className="size-6" />
      </span>
      <span className="flex min-w-0 flex-col text-left leading-tight">
        <span className={cn('text-[11px] font-medium uppercase tracking-wider', model.recommended ? 'text-ink/70' : 'text-muted')}>{model.eyebrow}</span>{' '}
        <span className="font-display text-lg font-bold">{model.title}</span>
      </span>
    </>
  );
  const className = cn(
    'focus-ring flex min-h-[4.25rem] w-full items-center gap-3 rounded-2xl px-4 py-3 transition-colors duration-200 sm:w-auto sm:min-w-[15rem]',
    model.recommended ? 'bg-brand text-ink hover:bg-brand-400' : 'border border-white/15 bg-white/[0.04] text-fg hover:border-white/30 hover:bg-white/[0.08]',
  );
  return (
    <div className="flex flex-col gap-2">
      {model.action.type === 'link' ? (
        // Names come from the visible text (WCAG 2.5.3 label-in-name); no aria-label that could drift from it.
        <a href={model.action.href} target="_blank" rel="noopener noreferrer" className={className}>{inner}<span className="sr-only"> (opens in a new tab)</span></a>
      ) : (
        <button type="button" className={className} onClick={() => onAction(model)} data-testid={`download-${model.id}`}>{inner}</button>
      )}
      {model.secondary && (
        <a href={model.secondary.href} target="_blank" rel="noopener noreferrer" className="focus-ring inline-flex min-h-touch items-center self-start rounded text-sm font-medium text-muted underline-offset-4 hover:text-fg hover:underline">
          {model.secondary.label}
        </a>
      )}
      {model.badge && (
        <span className="self-start rounded-full border border-white/10 px-2.5 py-1 text-[11px] font-medium text-muted">{model.badge}</span>
      )}
    </div>
  );
}

function Steps({ steps }: { steps: Array<{ icon: React.ReactNode; text: React.ReactNode }> }) {
  return (
    <ol className="space-y-3">
      {steps.map((step, index) => (
        <li key={index} className="flex items-start gap-3 rounded-2xl bg-surface-sunken p-3 text-sm leading-relaxed text-fg">
          <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand font-display text-sm font-bold text-ink">{index + 1}</span>
          <span className="flex flex-1 items-start gap-2 pt-1">{step.icon}<span>{step.text}</span></span>
        </li>
      ))}
    </ol>
  );
}

function InstallSheet({ sheet, onClose }: { sheet: Sheet; onClose: () => void }) {
  return (
    <Dialog
      open={sheet !== null}
      onOpenChange={(next) => !next && onClose()}
      title={sheet === 'ios' ? 'Add Rangade to your Home Screen' : 'Install the Rangade app'}
      description={sheet === 'ios'
        ? 'Works on iPhone and iPad in Safari. The app opens full screen, straight to sign-in.'
        : 'Install the web app from your browser. It opens full screen, straight to sign-in.'}
      footer={<Button onClick={onClose}>Got it</Button>}
    >
      {sheet === 'ios' ? (
        <Steps steps={[
          { icon: <Share aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />, text: <>Open this page in <strong>Safari</strong> and tap the <strong>Share</strong> button.</> },
          { icon: <PlusSquare aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />, text: <>Scroll down and tap <strong>Add to Home Screen</strong>.</> },
          { icon: <Smartphone aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />, text: <>Tap <strong>Add</strong>, then open <strong>Rangade</strong> from your Home Screen and sign in.</> },
        ]} />
      ) : (
        <Steps steps={[
          { icon: <MoreVertical aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />, text: <>Open this page in <strong>Chrome</strong> (or your browser) and tap the <strong>menu</strong> (⋮).</> },
          { icon: <Download aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />, text: <>Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.</> },
          { icon: <Smartphone aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />, text: <>Open <strong>Rangade</strong> from your Home screen and sign in.</> },
        ]} />
      )}
      <p className="mt-4 text-xs leading-relaxed text-muted">
        On a computer? Open this site on your phone, or use the install icon in your browser’s address bar.
      </p>
    </Dialog>
  );
}

export function DownloadsSection({ profile }: { profile: PublicSiteProfile | undefined }) {
  const platform = usePlatform();
  const canPromptInstall = useCanPromptInstall();
  const [sheet, setSheet] = useState<Sheet>(null);
  const buttons = downloadButtons(profile, { platform, canPromptInstall });

  const onAction = async (model: DownloadButtonModel) => {
    if (model.action.type === 'install-prompt') {
      const outcome = await installPromptStore.prompt();
      if (outcome === 'accepted') toast.success('Installing Rangade', { description: 'Open it from your Home screen and sign in.' });
      else if (outcome === 'unavailable') setSheet('android');
      return;
    }
    if (model.action.type === 'instructions') setSheet(model.action.sheet);
  };

  return (
    <Section id="download" labelledBy="download-title" className="relative">
      <Reveal>
        <div className="relative overflow-hidden rounded-[32px] border border-white/10 bg-surface p-6 sm:p-10">
          <div aria-hidden className="pointer-events-none absolute -right-20 -top-24 size-72 rounded-full bg-teal/15 blur-3xl" />
          <div aria-hidden className="pointer-events-none absolute -bottom-24 -left-16 size-72 rounded-full bg-brand/10 blur-3xl" />
          <div className="relative grid grid-cols-1 items-center gap-8 lg:grid-cols-[1.2fr_1fr]">
            <div>
              <SectionHeading
                id="download-title"
                eyebrow="Get the app"
                title={<>Rangade on your phone</>}
                intro="Members and staff use the same app. Download it below, or install the web app — it opens straight to sign-in and stays up to date automatically."
              />
              <div className="flex flex-col gap-4 sm:flex-row sm:flex-wrap">
                {buttons.map((model) => <StoreButton key={model.id} model={model} onAction={(m) => void onAction(m)} />)}
              </div>
            </div>
            <ul className="space-y-3 text-sm text-muted">
              <li className="flex items-start gap-3"><MonitorSmartphone aria-hidden className="mt-0.5 size-5 shrink-0 text-mint" />Works on Android, iPhone, iPad and computers.</li>
              <li className="flex items-start gap-3"><Smartphone aria-hidden className="mt-0.5 size-5 shrink-0 text-mint" />Your sign-in is given by the gym when you join — ask at the front desk.</li>
              <li className="flex items-start gap-3"><Download aria-hidden className="mt-0.5 size-5 shrink-0 text-mint" />No sign-up on this website; your records are created and kept by the gym.</li>
            </ul>
          </div>
        </div>
      </Reveal>
      <InstallSheet sheet={sheet} onClose={() => setSheet(null)} />
    </Section>
  );
}
