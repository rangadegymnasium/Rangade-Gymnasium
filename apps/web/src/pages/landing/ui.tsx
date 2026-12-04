import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import { cn } from '@/components/ui';

/** Landing-only primitives (kept local so the landing chunk stays small). */

export const btn = {
  base: 'focus-ring inline-flex min-h-touch items-center justify-center gap-2 rounded-full px-5 py-2.5 text-[15px] font-semibold transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-60',
  primary: 'bg-brand text-ink hover:bg-brand-400 shadow-[0_12px_32px_-14px_rgba(249,197,65,0.75)]',
  secondary: 'border border-white/15 bg-white/[0.04] text-fg hover:border-white/30 hover:bg-white/[0.08]',
  ghost: 'text-fg hover:bg-white/[0.06]',
};

export function buttonClass(variant: keyof Omit<typeof btn, 'base'> = 'primary', className?: string) {
  return cn(btn.base, btn[variant], className);
}

export function Section({ id, labelledBy, className, children }: { id: string; labelledBy: string; className?: string; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={labelledBy} className={cn('scroll-mt-24 overflow-x-clip px-5 py-16 sm:px-8 sm:py-24', className)}>
      <div className="mx-auto w-full max-w-6xl">{children}</div>
    </section>
  );
}

export function SectionHeading({ id, eyebrow, title, intro, center }: { id: string; eyebrow: string; title: React.ReactNode; intro?: React.ReactNode; center?: boolean }) {
  return (
    <div className={cn('mb-10 max-w-2xl', center && 'mx-auto text-center')}>
      <p className="mb-3 text-xs font-semibold uppercase tracking-[0.18em] text-brand">{eyebrow}</p>
      <h2 id={id} className="break-words font-display text-3xl font-bold leading-[1.1] tracking-tight text-fg sm:text-[2.6rem]">{title}</h2>
      {intro && <p className="mt-4 text-[15px] leading-relaxed text-muted sm:text-base">{intro}</p>}
    </div>
  );
}

/**
 * Fades content up once when scrolled into view. Content is visible by default (no JS / no
 * IntersectionObserver / reduced motion) — the effect only ever hides it briefly before revealing.
 */
export function Reveal({ children, className, delay = 0 }: { children: React.ReactNode; className?: string; delay?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'idle' | 'hidden' | 'shown'>('idle');
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const rect = el.getBoundingClientRect();
    if (rect.top < window.innerHeight) return; // already on screen: never hide it
    setState('hidden');
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setState('shown');
        observer.disconnect();
      }
    }, { rootMargin: '0px 0px -8% 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      style={delay && state !== 'idle' ? { transitionDelay: `${delay}ms` } : undefined}
      className={cn(
        'transition-[opacity,transform] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
        state === 'hidden' && 'translate-y-6 opacity-0',
        className,
      )}
    >
      {children}
    </div>
  );
}
