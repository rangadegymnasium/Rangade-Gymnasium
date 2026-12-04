import { BellRing, CalendarCheck, CheckCircle2, FileText, Home, QrCode, User } from 'lucide-react';
import { cn } from '@/components/ui';

/**
 * Pure-CSS phone illustrating the member app (placeholder content, no real member data and no
 * store artwork). Decorative: the surrounding copy carries the meaning for screen readers.
 */
export function PhoneMockup({ variant = 'home' }: { variant?: 'home' | 'payments' }) {
  return (
    <figure className="relative" aria-label="Illustration of the Rangade member app">
      <div aria-hidden className="absolute inset-x-6 -bottom-6 h-16 rounded-full bg-brand/20 blur-2xl" />
      <div
        aria-hidden
        className={cn(
          'relative w-[17.5rem] max-w-full rounded-[2.75rem] border border-white/10 bg-ink-950 p-2.5 shadow-phone sm:w-[19rem]',
          variant === 'home' ? 'motion-safe:lg:rotate-[2deg]' : 'motion-safe:lg:-rotate-[2deg]',
        )}
      >
        <div className="relative overflow-hidden rounded-[2.25rem] bg-canvas">
          <div className="absolute left-1/2 top-2 z-10 h-5 w-24 -translate-x-1/2 rounded-full bg-ink-950" />
          <div className="flex items-center justify-between px-6 pb-2 pt-3 text-[10px] font-semibold text-muted">
            <span>9:41</span><span className="flex gap-1"><span className="h-2 w-3 rounded-sm bg-muted/60" /><span className="h-2 w-4 rounded-sm bg-muted/60" /></span>
          </div>
          <div className="min-h-[29rem] space-y-3 px-4 pb-20 pt-4">
            {variant === 'home' ? <HomeScreen /> : <PaymentsScreen />}
          </div>
          <div className="absolute inset-x-4 bottom-3 flex items-center justify-around rounded-full bg-ink-700 px-3 py-2.5 shadow-dock">
            {[Home, CalendarCheck, FileText, User].map((Icon, i) => (
              <span key={i} className={cn('flex size-9 items-center justify-center rounded-full', i === (variant === 'home' ? 0 : 2) ? 'bg-brand text-ink' : 'text-muted')}>
                <Icon className="size-4" />
              </span>
            ))}
          </div>
        </div>
      </div>
      <figcaption className="sr-only">Sample screen with placeholder details.</figcaption>
    </figure>
  );
}

function Bar({ className }: { className?: string }) {
  return <span className={cn('block h-2 rounded-full bg-white/10', className)} />;
}

function HomeScreen() {
  return (
    <>
      <div className="flex items-center justify-between">
        <div className="space-y-1.5"><p className="text-[11px] text-muted">Good morning</p><p className="font-display text-base font-bold text-fg">Your name</p></div>
        <span className="flex size-9 items-center justify-center rounded-full bg-surface text-muted"><BellRing className="size-4" /></span>
      </div>
      <div className="rounded-[1.4rem] bg-brand p-4 text-ink">
        <div className="flex items-center justify-between text-[11px] font-semibold"><span>Membership</span><span className="rounded-full bg-ink/10 px-2 py-0.5">Active</span></div>
        <div className="mt-3 flex items-end justify-between">
          <div><p className="font-display text-4xl font-bold leading-none">24</p><p className="text-[11px] font-medium">days left</p></div>
          <div className="relative size-16 rounded-full" style={{ background: 'conic-gradient(#1A1A1A 0 80%, rgba(26,26,26,0.15) 80% 100%)' }}>
            <span className="absolute inset-2 rounded-full bg-brand" />
          </div>
        </div>
        <p className="mt-3 text-[11px] font-medium opacity-80">Reminder before it ends</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-[1.2rem] bg-surface p-3"><QrCode className="size-5 text-teal" /><p className="mt-2 text-xs font-semibold text-fg">Pay by UPI</p><Bar className="mt-2 w-12" /></div>
        <div className="rounded-[1.2rem] bg-surface p-3"><FileText className="size-5 text-mint" /><p className="mt-2 text-xs font-semibold text-fg">Receipts</p><Bar className="mt-2 w-14" /></div>
      </div>
      <div className="space-y-2 rounded-[1.2rem] bg-surface p-3">
        <p className="text-xs font-semibold text-fg">Reminders</p>
        <div className="flex items-center gap-2"><BellRing className="size-3.5 text-brand" /><Bar className="flex-1" /></div>
        <div className="flex items-center gap-2"><BellRing className="size-3.5 text-muted" /><Bar className="w-2/3" /></div>
      </div>
    </>
  );
}

function PaymentsScreen() {
  return (
    <>
      <p className="font-display text-lg font-bold text-fg">Payments</p>
      <div className="rounded-[1.4rem] bg-surface p-4">
        <div className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-white p-1.5">
            <span className="grid size-full grid-cols-3 gap-[2px]">
              {Array.from({ length: 9 }, (_, i) => <span key={i} className={cn('rounded-[1px]', [0, 2, 4, 6, 8, 5].includes(i) ? 'bg-ink' : 'bg-transparent')} />)}
            </span>
          </span>
          <div className="flex-1 space-y-1.5"><p className="text-xs font-semibold text-fg">Renew with UPI</p><Bar className="w-24" /></div>
        </div>
        <span className="mt-4 block rounded-full bg-brand py-2 text-center text-xs font-bold text-ink">Open UPI app</span>
      </div>
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-3 rounded-[1.2rem] bg-surface p-3">
          <span className="flex size-9 items-center justify-center rounded-xl bg-mint/15 text-mint"><CheckCircle2 className="size-4" /></span>
          <div className="flex-1 space-y-1.5"><p className="text-xs font-semibold text-fg">Receipt</p><Bar className={i === 1 ? 'w-16' : 'w-20'} /></div>
          <FileText className="size-4 text-muted" />
        </div>
      ))}
    </>
  );
}
