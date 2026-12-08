import { useState } from 'react';
import { cn } from './cn';

/**
 * The gym's shield logo (public/logo-*.webp, generated from assets/logo.png by `npm run assets:generate`).
 * Decorative: always next to visible gym/app text, so it is hidden from assistive tech. Size it with className.
 * `src`: the gym's own uploaded logo (signed-in shells, invoices); the built-in logo stays the fallback and is
 * always used on the public landing and login pages.
 */
export function BrandLogo({ className, eager = false, src }: { className?: string; eager?: boolean; src?: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  // The gym's uploaded logo (public URL in the 'branding' bucket, or a data: URL in the demo); built-in logo otherwise.
  if (src && failed !== src) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden
        draggable={false}
        decoding="async"
        loading={eager ? 'eager' : 'lazy'}
        onError={() => setFailed(src)}
        data-testid="brand-logo"
        data-custom-logo=""
        className={cn('shrink-0 select-none object-contain', className)}
      />
    );
  }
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
