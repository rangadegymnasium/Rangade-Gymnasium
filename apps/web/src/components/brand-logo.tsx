import { cn } from './cn';

/**
 * The gym's shield logo (public/logo-*.webp, generated from assets/logo.png by `npm run assets:generate`).
 * Decorative: always next to visible gym/app text, so it is hidden from assistive tech. Size it with className.
 */
export function BrandLogo({ className, eager = false }: { className?: string; eager?: boolean }) {
  return (
    <img
      src="/logo-192.webp"
      srcSet="/logo-96.webp 96w, /logo-192.webp 192w, /logo-512.webp 512w"
      sizes="(min-width: 640px) 160px, 96px"
      alt=""
      aria-hidden
      draggable={false}
      decoding="async"
      loading={eager ? 'eager' : 'lazy'}
      width={192}
      height={192}
      data-testid="brand-logo"
      className={cn('shrink-0 select-none object-contain', className)}
    />
  );
}
