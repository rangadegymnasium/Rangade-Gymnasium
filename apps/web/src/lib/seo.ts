/**
 * Search/SEO data for the public landing page, built ONLY from verified, owner-provided facts (gym-facts.ts):
 * no ratings, reviews, prices, timings or "best gym" claims. Relative imports only: vite.config.ts also loads this
 * file to write the same title, description and JSON-LD into the static index.html (crawlers and link previews
 * read that before any JavaScript runs).
 */
import { GYM_FACTS, SECOND_BRANCH } from './gym-facts.ts';

export const LANDING_TITLE = 'Gym in Nalasopara East | Rangade Gymnasium & Rangade Fitness Point';

export const LANDING_DESCRIPTION =
  'Rangade Gymnasium (Damodar Nagar) and Rangade Fitness Point (Achole Road, Oswal Nagari): gyms in Nalasopara East, Vasai-Virar. Call +91 73855 41771 to join.';

export const LANDING_KEYWORDS = [
  'gym in Nalasopara East',
  'gym in Nalasopara',
  'gym near me Nalasopara East',
  'Rangade Gymnasium',
  'Rangade Gym',
  'Rangade Fitness Point',
  'gym Damodar Nagar',
  'gym Achole Road',
  'gym Oswal Nagari',
  'fitness centre Vasai-Virar',
  'gym in Vasai Virar',
  'gym in Palghar',
  'gym membership Nalasopara',
].join(', ');

export const SHARE_IMAGE = { url: `${GYM_FACTS.siteUrl}/pwa-512x512.png`, width: 512, height: 512, alt: 'Rangade Gymnasium logo' };

/** Areas the two branches serve (places only, no claims). */
export const AREAS_SERVED = ['Nalasopara East', 'Nallasopara', 'Damodar Nagar', 'Achole Road', 'Oswal Nagari', 'Vasai-Virar', 'Palghar'];

const PHONE = GYM_FACTS.phoneDisplay;
const MAIN_ADDRESS = `${GYM_FACTS.addressLine1}, ${GYM_FACTS.addressLine2}, ${GYM_FACTS.city}, ${GYM_FACTS.state} ${GYM_FACTS.postalCode}`;
const BRANCH_ADDRESS = `${SECOND_BRANCH.lines.join(', ')}, ${SECOND_BRANCH.city} ${SECOND_BRANCH.postalCode}, ${SECOND_BRANCH.state}`;

/** Visible on the landing page AND emitted as FAQPage JSON-LD (Google requires the answers to be on the page). */
export const LANDING_FAQ: ReadonlyArray<{ q: string; a: string }> = [
  {
    q: 'Where are Rangade gyms in Nalasopara East?',
    a: `There are two branches. ${GYM_FACTS.name}: ${MAIN_ADDRESS}. ${SECOND_BRANCH.name}: ${BRANCH_ADDRESS}.`,
  },
  {
    q: 'How do I join Rangade Gymnasium or Rangade Fitness Point?',
    a: `Walk in to either branch, or call or WhatsApp ${PHONE}. The front desk sets up your membership and your sign-in for the Rangade member app.`,
  },
  {
    q: 'What are the membership fees and gym timings?',
    a: `Current plans are listed on this page when the gym publishes them. For fees, offers and timings, call or WhatsApp ${PHONE}.`,
  },
  {
    q: 'Can I pay my gym fees by UPI?',
    a: 'Yes. Members can pay membership fees by UPI in the Rangade app. The gym checks each payment and then issues the invoice and receipt in the app.',
  },
  {
    q: 'Is there a Rangade member app?',
    a: 'Yes. Members use the Rangade app on Android or in any web browser to see their membership, pay fees, get renewal reminders and download receipts.',
  },
];

function postalAddress(street: string, locality: string, city: string, state: string, postalCode: string) {
  return {
    '@type': 'PostalAddress',
    streetAddress: street,
    addressLocality: `${locality}, ${city}`,
    addressRegion: state,
    postalCode,
    addressCountry: GYM_FACTS.country,
  };
}

function mapUrl(name: string, address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${name}, ${address}`)}`;
}

/** JSON-LD @graph: organisation, website, both branches and the FAQ. ONLY verified facts. */
export function gymJsonLd(): Record<string, unknown> {
  const site = GYM_FACTS.siteUrl;
  const areaServed = AREAS_SERVED.map((name) => ({ '@type': 'Place', name }));
  const contactPoint = {
    '@type': 'ContactPoint',
    telephone: GYM_FACTS.phoneE164,
    email: GYM_FACTS.email,
    contactType: 'customer service',
    areaServed: 'IN',
    availableLanguage: ['en', 'hi', 'mr'],
  };
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${site}/#org`,
        name: GYM_FACTS.name,
        legalName: GYM_FACTS.legalName,
        url: `${site}/`,
        logo: { '@type': 'ImageObject', url: SHARE_IMAGE.url, width: SHARE_IMAGE.width, height: SHARE_IMAGE.height },
        email: GYM_FACTS.email,
        telephone: GYM_FACTS.phoneE164,
        contactPoint,
        subOrganization: [{ '@id': `${site}/#gym` }, { '@id': `${site}/#fitness-point` }],
      },
      {
        '@type': 'WebSite',
        '@id': `${site}/#website`,
        url: `${site}/`,
        name: GYM_FACTS.name,
        inLanguage: 'en-IN',
        publisher: { '@id': `${site}/#org` },
      },
      {
        '@type': ['ExerciseGym', 'LocalBusiness'],
        '@id': `${site}/#gym`,
        name: GYM_FACTS.name,
        legalName: GYM_FACTS.legalName,
        url: `${site}/`,
        telephone: GYM_FACTS.phoneE164,
        email: GYM_FACTS.email,
        image: SHARE_IMAGE.url,
        logo: SHARE_IMAGE.url,
        address: postalAddress(`${GYM_FACTS.addressLine1}, ${GYM_FACTS.addressLine2}`, GYM_FACTS.locality, GYM_FACTS.city, GYM_FACTS.state, GYM_FACTS.postalCode),
        hasMap: mapUrl(GYM_FACTS.name, MAIN_ADDRESS),
        areaServed,
        paymentAccepted: 'Cash, UPI',
        currenciesAccepted: 'INR',
        parentOrganization: { '@id': `${site}/#org` },
        department: [{ '@id': `${site}/#fitness-point` }],
      },
      {
        '@type': ['ExerciseGym', 'LocalBusiness'],
        '@id': `${site}/#fitness-point`,
        name: SECOND_BRANCH.name,
        url: `${site}/#contact`,
        telephone: GYM_FACTS.phoneE164,
        email: GYM_FACTS.email,
        image: SHARE_IMAGE.url,
        address: postalAddress(SECOND_BRANCH.lines.join(', '), SECOND_BRANCH.locality, SECOND_BRANCH.city, SECOND_BRANCH.state, SECOND_BRANCH.postalCode),
        hasMap: mapUrl(SECOND_BRANCH.name, BRANCH_ADDRESS),
        areaServed,
        paymentAccepted: 'Cash, UPI',
        currenciesAccepted: 'INR',
        parentOrganization: { '@id': `${site}/#org` },
      },
      {
        '@type': 'FAQPage',
        '@id': `${site}/#faq`,
        mainEntity: LANDING_FAQ.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
      },
    ],
  };
}

/** Meta tags for the landing page (also written into the static index.html at build). */
export const LANDING_META: Array<[attr: 'name' | 'property', key: string, value: string]> = [
  ['name', 'description', LANDING_DESCRIPTION],
  ['name', 'keywords', LANDING_KEYWORDS],
  ['name', 'robots', 'index, follow, max-image-preview:large, max-snippet:-1'],
  ['name', 'geo.region', 'IN-MH'],
  ['name', 'geo.placename', 'Nalasopara East, Vasai-Virar, Palghar'],
  ['property', 'og:type', 'website'],
  ['property', 'og:site_name', GYM_FACTS.name],
  ['property', 'og:title', LANDING_TITLE],
  ['property', 'og:description', LANDING_DESCRIPTION],
  ['property', 'og:url', `${GYM_FACTS.siteUrl}/`],
  ['property', 'og:image', SHARE_IMAGE.url],
  ['property', 'og:image:width', String(SHARE_IMAGE.width)],
  ['property', 'og:image:height', String(SHARE_IMAGE.height)],
  ['property', 'og:image:alt', SHARE_IMAGE.alt],
  ['property', 'og:locale', 'en_IN'],
  ['name', 'twitter:card', 'summary'],
  ['name', 'twitter:title', LANDING_TITLE],
  ['name', 'twitter:description', LANDING_DESCRIPTION],
  ['name', 'twitter:image', SHARE_IMAGE.url],
  ['name', 'twitter:image:alt', SHARE_IMAGE.alt],
];

const escapeAttr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** The <head> tags vite.config.ts writes into index.html (same data the landing page sets at runtime). */
export function staticHeadTags(): string {
  const meta = LANDING_META.map(([attr, key, value]) => `    <meta ${attr}="${key}" content="${escapeAttr(value)}" />`).join('\n');
  // "<" escaped so the JSON can never close the script element.
  const ld = JSON.stringify(gymJsonLd()).replace(/</g, '\\u003c');
  return `${meta}\n    <link rel="canonical" href="${GYM_FACTS.siteUrl}/" />\n    <script type="application/ld+json" id="gym-jsonld">${ld}</script>`;
}
