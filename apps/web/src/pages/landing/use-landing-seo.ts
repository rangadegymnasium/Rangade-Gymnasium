import { useEffect } from 'react';
import { GYM_FACTS } from '@/lib/gym-facts';

export const LANDING_TITLE = 'Rangade Gymnasium — Gym in Nalasopara West, Vasai-Virar';
export const LANDING_DESCRIPTION =
  'Rangade Gymnasium, Damodar Nagar, Nalasopara West (Vasai-Virar). Call +91 73855 41771 to join. Members get the Rangade app for membership, UPI payments, reminders and receipts.';

/** JSON-LD with ONLY verified facts (no ratings, reviews, prices or timings). */
export function gymJsonLd(): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': ['ExerciseGym', 'LocalBusiness'],
    '@id': `${GYM_FACTS.siteUrl}/#gym`,
    name: GYM_FACTS.name,
    legalName: GYM_FACTS.legalName,
    url: `${GYM_FACTS.siteUrl}/`,
    telephone: GYM_FACTS.phoneE164,
    email: GYM_FACTS.email,
    image: `${GYM_FACTS.siteUrl}/pwa-512x512.png`,
    address: {
      '@type': 'PostalAddress',
      streetAddress: `${GYM_FACTS.addressLine1}, ${GYM_FACTS.addressLine2}`,
      addressLocality: `${GYM_FACTS.locality}, ${GYM_FACTS.city}`,
      addressRegion: GYM_FACTS.state,
      postalCode: GYM_FACTS.postalCode,
      addressCountry: GYM_FACTS.country,
    },
  };
}

const META: Array<[attr: 'name' | 'property', key: string, value: string]> = [
  ['name', 'description', LANDING_DESCRIPTION],
  ['property', 'og:type', 'website'],
  ['property', 'og:site_name', GYM_FACTS.name],
  ['property', 'og:title', LANDING_TITLE],
  ['property', 'og:description', LANDING_DESCRIPTION],
  ['property', 'og:url', `${GYM_FACTS.siteUrl}/`],
  ['property', 'og:image', `${GYM_FACTS.siteUrl}/pwa-512x512.png`],
  ['property', 'og:locale', 'en_IN'],
  ['name', 'twitter:card', 'summary'],
  ['name', 'twitter:title', LANDING_TITLE],
  ['name', 'twitter:description', LANDING_DESCRIPTION],
  ['name', 'robots', 'index, follow'],
];

/** Sets title/meta/canonical/JSON-LD for the landing page and restores the previous values on unmount. */
export function useLandingSeo() {
  useEffect(() => {
    const head = document.head;
    const previousTitle = document.title;
    document.title = LANDING_TITLE;
    const restore: Array<() => void> = [];
    for (const [attr, key, value] of META) {
      let el = head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
      if (el) {
        const before = el.getAttribute('content');
        el.setAttribute('content', value);
        const target = el;
        restore.push(() => { if (before === null) target.removeAttribute('content'); else target.setAttribute('content', before); });
      } else {
        el = document.createElement('meta');
        el.setAttribute(attr, key);
        el.setAttribute('content', value);
        head.appendChild(el);
        const created = el;
        restore.push(() => created.remove());
      }
    }
    let canonical = head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.rel = 'canonical';
      head.appendChild(canonical);
      const created = canonical;
      restore.push(() => created.remove());
    }
    canonical.href = `${GYM_FACTS.siteUrl}/`;
    const ld = document.createElement('script');
    ld.type = 'application/ld+json';
    ld.id = 'gym-jsonld';
    ld.text = JSON.stringify(gymJsonLd());
    head.querySelector('#gym-jsonld')?.remove();
    head.appendChild(ld);
    restore.push(() => ld.remove());
    return () => {
      document.title = previousTitle;
      restore.reverse().forEach((fn) => fn());
    };
  }, []);
}
