import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { brandingPathFromUrl, isDirectImageUrl, parseStorageRef, setImageRefSignerForTests, useImageRef } from './image-ref';

describe('image references', () => {
  afterEach(() => setImageRefSignerForTests(null));

  it('treats URLs as direct', () => {
    expect(isDirectImageUrl('https://x.test/a.jpg')).toBe(true);
    expect(isDirectImageUrl('data:image/webp;base64,AAAA')).toBe(true);
    expect(isDirectImageUrl('/logo-192.webp')).toBe(true);
    expect(isDirectImageUrl('member-photos/g/m/p.webp')).toBe(false);
    expect(isDirectImageUrl('//evil.test/x')).toBe(false);
  });

  it('parses private bucket references only', () => {
    expect(parseStorageRef('member-photos/g/m/photo-1.webp')).toEqual({ bucket: 'member-photos', path: 'g/m/photo-1.webp' });
    expect(parseStorageRef('profile-photos/g/u/photo-1.webp')).toEqual({ bucket: 'profile-photos', path: 'g/u/photo-1.webp' });
    expect(parseStorageRef('branding/g/logo.webp')).toBeNull();
    expect(parseStorageRef('member-photos/../x.webp')).toBeNull();
    expect(parseStorageRef(null)).toBeNull();
  });

  it('extracts the branding path from a public logo URL', () => {
    expect(brandingPathFromUrl('https://abc.supabase.co/storage/v1/object/public/branding/gym-1/logo-1.webp')).toBe('gym-1/logo-1.webp');
    expect(brandingPathFromUrl('https://elsewhere.test/logo.png')).toBeNull();
  });

  it('useImageRef returns direct URLs at once and signs private references once per ref', async () => {
    const signer = vi.fn(async (ref: string) => `https://signed.test/${ref}`);
    setImageRefSignerForTests(signer);
    expect(renderHook(() => useImageRef('https://x.test/a.jpg')).result.current).toBe('https://x.test/a.jpg');
    expect(renderHook(() => useImageRef(null)).result.current).toBeNull();
    const first = renderHook(() => useImageRef('member-photos/g/m/p.webp'));
    const second = renderHook(() => useImageRef('member-photos/g/m/p.webp'));
    await waitFor(() => expect(first.result.current).toBe('https://signed.test/member-photos/g/m/p.webp'));
    await waitFor(() => expect(second.result.current).toBe('https://signed.test/member-photos/g/m/p.webp'));
    expect(signer).toHaveBeenCalledTimes(1);
    expect(signer).toHaveBeenCalledWith('member-photos/g/m/p.webp', 3600);
  });

  it('falls back to null when signing fails', async () => {
    setImageRefSignerForTests(async () => { throw new Error('nope'); });
    const hook = renderHook(() => useImageRef('profile-photos/g/u/p.webp'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(hook.result.current).toBeNull();
  });
});
