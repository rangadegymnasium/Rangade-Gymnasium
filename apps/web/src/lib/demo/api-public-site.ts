import { ApiError } from '@/lib/api/errors';
import { GYM_FACTS } from '@/lib/gym-facts';
import type { PublicSiteApi, PublicSiteProfile, PublicSiteSettings, PublicSiteSettingsInput } from '@/types/public-site';
import type { MembershipPlan } from '@/types/domain';
import { addAudit, commit, db, permissionsFor, requireAdmin } from './helpers';
import type { DemoDb } from './types';

type SiteDb = DemoDb & { public_site_settings?: PublicSiteSettings };

const DEFAULTS: PublicSiteSettings = {
  public_show_plans: true,
  public_opening_hours: null,
  android_apk_url: null,
  play_store_url: null,
  app_store_url: null,
  ios_testflight_url: null,
};

const URL_KEYS = ['android_apk_url', 'play_store_url', 'app_store_url', 'ios_testflight_url'] as const;
const HTTPS_RE = /^https:\/\/[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+(:\d{1,5})?(\/[^\s"<>\\`]*)?$/;

export function isValidPublicHttpsUrl(value: string): boolean {
  return value.length <= 500 && HTTPS_RE.test(value);
}

function read(database: DemoDb): PublicSiteSettings {
  return { ...DEFAULTS, ...((database as SiteDb).public_site_settings ?? {}) };
}

function durationLabel(plan: MembershipPlan): string {
  if (plan.plan_type === 'custom' || !plan.duration_months) {
    const days = plan.duration_days ?? 0;
    return `${days} ${days === 1 ? 'day' : 'days'}`;
  }
  if (plan.duration_months % 12 === 0) {
    const years = plan.duration_months / 12;
    return `${years} ${years === 1 ? 'year' : 'years'}`;
  }
  return `${plan.duration_months} ${plan.duration_months === 1 ? 'month' : 'months'}`;
}

/** Demo adapter: real public gym facts + the demo store's plans; flagged `demo: true`. */
export const demoPublicSiteApi: PublicSiteApi = {
  async profile(): Promise<PublicSiteProfile> {
    const database = db();
    const settings = read(database);
    const plans = settings.public_show_plans
      ? database.plans
          .filter((plan) => plan.is_active)
          .sort((a, b) => a.price_minor - b.price_minor || a.name.localeCompare(b.name))
          .map((plan) => ({
            name: plan.name,
            duration_label: durationLabel(plan),
            price_minor: plan.price_minor,
            tax_inclusive: plan.tax_inclusive || plan.tax_rate_bps === 0,
          }))
      : [];
    return {
      display_name: GYM_FACTS.name,
      address_line1: GYM_FACTS.addressLine1,
      address_line2: GYM_FACTS.addressLine2,
      city: GYM_FACTS.city,
      state: GYM_FACTS.state,
      postal_code: GYM_FACTS.postalCode,
      country: 'India',
      phone: GYM_FACTS.phoneE164,
      email: GYM_FACTS.email,
      opening_hours: settings.public_opening_hours,
      whatsapp: GYM_FACTS.whatsappDigits,
      show_plans: settings.public_show_plans,
      plans,
      android_url: settings.android_apk_url,
      play_store_url: settings.play_store_url,
      app_store_url: settings.app_store_url,
      ios_url: settings.ios_testflight_url,
      demo: true,
    };
  },

  async settings() {
    const database = db();
    requireAdmin(database);
    return read(database);
  },

  async saveSettings(input: PublicSiteSettingsInput) {
    const database = db();
    const profile = requireAdmin(database);
    if (permissionsFor(profile).manage_settings === false) {
      throw new ApiError('FORBIDDEN', 'You need the manage settings permission to change the website.');
    }
    const next: PublicSiteSettings = { ...read(database) };
    if (input.public_show_plans !== undefined) {
      if (typeof input.public_show_plans !== 'boolean') throw new ApiError('VALIDATION', 'Show plan prices must be on or off.');
      next.public_show_plans = input.public_show_plans;
    }
    if (input.public_opening_hours !== undefined) {
      const hours = (input.public_opening_hours ?? '').trim();
      if (hours.length > 300) throw new ApiError('VALIDATION', 'Opening hours must be text of at most 300 characters.');
      next.public_opening_hours = hours || null;
    }
    for (const key of URL_KEYS) {
      const raw = input[key];
      if (raw === undefined) continue;
      const value = (raw ?? '').trim();
      if (value && !isValidPublicHttpsUrl(value)) throw new ApiError('VALIDATION', 'App links must be full https:// web addresses.');
      next[key] = value || null;
    }
    (database as SiteDb).public_site_settings = next;
    addAudit(database, 'settings.public_site_update', 'gym', database.gym.id, { profile, context: { changed_keys: Object.keys(input) } });
    commit(database);
    return next;
  },
};
