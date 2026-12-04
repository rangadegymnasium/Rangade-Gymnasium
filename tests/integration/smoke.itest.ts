import { describe, expect, it } from 'vitest';
import { supabaseApi as api } from '@/lib/api/supabase';
import { signInAsOwner, signOut } from './harness';

describe('harness smoke', () => {
  it('anon reads the public site profile', async () => {
    signOut();
    const profile = await api.publicSite.profile();
    expect(profile.display_name).toBe('Integration Gym');
  });
  it('owner bootstraps through app_bootstrap', async () => {
    signInAsOwner();
    const state = await api.bootstrap();
    expect(state.user?.role).toBe('admin');
    expect(state.gym?.display_name).toBe('Integration Gym');
  });
});
