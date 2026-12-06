/**
 * Verified public facts about the gym (owner-provided). The landing page, SEO tags and JSON-LD use ONLY
 * these plus live data from public_site_profile — never invented reviews, ratings, counts or timings.
 */
export const GYM_FACTS = {
  name: 'Rangade Gymnasium',
  legalName: 'Rangade Gym',
  addressLine1: 'Damodar Nagar',
  addressLine2: 'Nalasopara East',
  locality: 'Nallasopara',
  city: 'Vasai-Virar',
  state: 'Maharashtra',
  postalCode: '401209',
  country: 'IN',
  phoneE164: '+917385541771',
  phoneDisplay: '+91 73855 41771',
  whatsappDigits: '917385541771',
  email: 'rangadegymnasium@gmail.com',
  siteUrl: 'https://rangade-gymnasium.vercel.app',
} as const;

export interface GymBranch {
  name: string;
  lines: readonly string[];
  locality: string;
  city: string;
  state: string;
  postalCode: string;
}

/** Second branch (owner-provided, 2026-12-06). Same phone, WhatsApp and email as the main gym. */
export const SECOND_BRANCH: GymBranch = {
  name: 'Rangade Fitness Point',
  lines: [
    'Shop No. 101 & 102, Sai Drushti Apartment',
    'Near Baba Sankul, Oswal Nagari, Achole Road',
    'Nalasopara East',
  ],
  locality: 'Nallasopara',
  city: 'Palghar',
  state: 'Maharashtra',
  postalCode: '401209',
};

export const WHATSAPP_GREETING = 'Hello Rangade Gymnasium, I would like to know more about membership. Please share the details.';

export function whatsappLink(digits: string | null | undefined, text: string = WHATSAPP_GREETING): string {
  const clean = (digits ?? '').replace(/\D/g, '') || GYM_FACTS.whatsappDigits;
  return `https://wa.me/${clean}?text=${encodeURIComponent(text)}`;
}

export function mapsLink(parts: Array<string | null | undefined>, name: string = GYM_FACTS.name): string {
  const query = [name, ...parts].filter(Boolean).join(', ');
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

export function telLink(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, '')}`;
}
