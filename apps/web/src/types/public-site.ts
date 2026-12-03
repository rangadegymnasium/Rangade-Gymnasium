/** Public website profile (anon RPC public_site_profile) — public business facts only, never member data. */
export interface PublicSitePlan {
  name: string;
  /** e.g. "1 month", "3 months", "1 year", "10 days" */
  duration_label: string;
  price_minor: number;
  /** True when the price shown is final (tax inclusive or untaxed); false means "+ GST". */
  tax_inclusive: boolean;
}

export interface PublicSiteProfile {
  display_name: string;
  address_line1: string;
  address_line2: string | null;
  city: string;
  state: string;
  postal_code: string;
  country?: string | null;
  phone: string;
  email: string;
  opening_hours: string | null;
  /** WhatsApp number as digits with country code (e.g. 917385541771), or null. */
  whatsapp: string | null;
  show_plans: boolean;
  plans: PublicSitePlan[];
  /** Direct Android APK download (https). */
  android_url: string | null;
  play_store_url: string | null;
  app_store_url: string | null;
  /** iOS beta (TestFlight) link (https). */
  ios_url: string | null;
  /** Present (true) only in the local demo adapter. */
  demo?: boolean;
}

/** Admin-editable website keys stored in gyms.settings (validated server-side). */
export interface PublicSiteSettings {
  public_show_plans: boolean;
  public_opening_hours: string | null;
  android_apk_url: string | null;
  play_store_url: string | null;
  app_store_url: string | null;
  ios_testflight_url: string | null;
}

export type PublicSiteSettingsInput = Partial<{ [K in keyof PublicSiteSettings]: PublicSiteSettings[K] | '' }>;

/** api.publicSite namespace. */
export interface PublicSiteApi {
  /** Works without a session (anon). Rate limited server-side. */
  profile(): Promise<PublicSiteProfile>;
  /** Admin (manage_settings). */
  settings(): Promise<PublicSiteSettings>;
  /** Admin (manage_settings). Empty string / null clears a key. */
  saveSettings(input: PublicSiteSettingsInput): Promise<PublicSiteSettings>;
}
