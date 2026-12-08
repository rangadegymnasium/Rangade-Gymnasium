import { useState } from 'react';
import { cn } from './cn';
import { useImageRef } from '@/lib/image-ref';

const palette = ['bg-brand text-ink', 'bg-mint text-ink', 'bg-teal text-ink', 'bg-[#E9DCC9] text-ink', 'bg-[#C9D6E9] text-ink'];

/** First letter/digit of a word, keeping combining marks (Devanagari vowel signs, viramas) with it. */
function leadingGrapheme(word: string): string {
  const m = /[\p{L}\p{N}][\p{M}]*/u.exec(word);
  return m ? m[0] : '';
}

/**
 * Up to two initials from the first and last words that contain a letter or digit. Bracketed notes and punctuation are
 * skipped ("Aarav D. (enquiry)" → "AD", never "A("); Unicode-aware (combining marks kept); "?" if none.
 */
export function initials(name: string | null | undefined): string {
  // Bracketed notes ("(enquiry)", "[old]") are annotations, not part of the name.
  const words = (name ?? '').replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').trim().split(/\s+/).map(leadingGrapheme).filter(Boolean);
  if (words.length === 0) return '?';
  const first = words[0]!;
  const last = words.length > 1 ? words[words.length - 1]! : '';
  return (first + last).toLocaleUpperCase('en-IN');
}

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export interface AvatarProps {
  name: string | null | undefined;
  /**
   * Optional photo: a URL (http(s)/data:) or a stored 'member-photos/…' / 'profile-photos/…' reference, which is
   * shown through a short-lived signed URL (lib/image-ref.ts). Initials are shown while it loads or if it fails.
   */
  src?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
  /** Decorative avatars next to a visible name should be hidden from screen readers (default true). */
  decorative?: boolean;
}

const sizes = { xs: 'size-7 text-[10px]', sm: 'size-9 text-xs', md: 'size-11 text-sm', lg: 'size-14 text-base', xl: 'size-20 text-xl' };

/** Photo avatar with an initials fallback (stable colour per name). */
export function Avatar({ name, src, size = 'md', className, decorative = true }: AvatarProps) {
  const label = name ?? 'Unknown';
  const url = useImageRef(src);
  const [failed, setFailed] = useState<string | null>(null);
  const common = cn('inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full font-display font-bold', sizes[size], className);
  if (url && failed !== url) {
    return <img src={url} alt={decorative ? '' : label} decoding="async" draggable={false} onError={() => setFailed(url)} className={cn(common, 'bg-surface-raised object-cover')} />;
  }
  return (
    <span className={cn(common, palette[hash(label) % palette.length])} aria-hidden={decorative || undefined} role={decorative ? undefined : 'img'} aria-label={decorative ? undefined : label}>
      {initials(name)}
    </span>
  );
}
