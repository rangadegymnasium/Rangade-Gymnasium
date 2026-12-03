import { afterEach, describe, expect, it, vi } from 'vitest';
import { isStandaloneDisplay, shouldSkipLanding } from './app-mode';

const original = window.matchMedia;
afterEach(() => { window.matchMedia = original; });

function mockDisplayMode(mode: string | null) {
  window.matchMedia = vi.fn((query: string) => ({ matches: mode !== null && query === `(display-mode: ${mode})`, media: query })) as unknown as typeof window.matchMedia;
}

describe('landing vs app mode', () => {
  it('shows the landing page in a normal browser tab', () => {
    mockDisplayMode('browser');
    expect(isStandaloneDisplay()).toBe(false);
    expect(shouldSkipLanding()).toBe(false);
  });

  it('still shows the landing page in an installed web app (owner request)', () => {
    mockDisplayMode('standalone');
    expect(isStandaloneDisplay()).toBe(true);
    expect(shouldSkipLanding()).toBe(false);
  });
});
