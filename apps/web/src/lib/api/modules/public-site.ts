import type { PublicSiteApi, PublicSiteProfile, PublicSiteSettings } from '@/types/public-site';

type Rpc = <T>(name: string, args?: Record<string, unknown>) => Promise<T>;

/**
 * Supabase implementation of api.publicSite. public_site_profile is granted to anon, so the
 * publishable-key client can call it without a session.
 */
export function createSupabasePublicSiteApi(rpc: Rpc): PublicSiteApi {
  return {
    async profile() {
      const row = await rpc<PublicSiteProfile>('public_site_profile');
      return { ...row, plans: Array.isArray(row?.plans) ? row.plans : [] };
    },
    settings: () => rpc<PublicSiteSettings>('public_site_settings_get'),
    saveSettings: (input) => rpc<PublicSiteSettings>('public_site_settings_save', { p_payload: input }),
  };
}
