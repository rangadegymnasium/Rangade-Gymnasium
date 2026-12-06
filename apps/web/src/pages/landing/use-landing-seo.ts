import { useEffect } from 'react';
import { GYM_FACTS } from '@/lib/gym-facts';
import { LANDING_META as META, LANDING_TITLE, gymJsonLd } from '@/lib/seo';

export { LANDING_DESCRIPTION, LANDING_TITLE, gymJsonLd } from '@/lib/seo';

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
